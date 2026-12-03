"""
worker.py — Standalone Event Consumer and DLQ Runner for Team Hub.

Long-polls AWS SQS (Floci) for task status events:
1. Long-polls 'team-hub-task-status-events'
2. Deserializes message into typed TaskStatusChangedEvent
3. Idempotently records ProjectActivity and ProcessedEvent in PostgreSQL
4. Deletes SQS message only upon successful completion
5. Handles failures gracefully: message is NOT deleted, allowing SQS to retry
   until RedrivePolicy automatically moves poison pills to the DLQ.
"""

import asyncio
from datetime import datetime, timezone
import json
import logging
import os
import signal
import sys
from typing import Any, Optional
from uuid import UUID

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

# Unbuffered stdout for immediate log display
sys.stdout.reconfigure(line_buffering=True)
sys.stderr.reconfigure(line_buffering=True)

from core.config import settings
from database.engine import async_session_factory
from models.activity import ProjectActivity
from models.processed_event import ProcessedEvent
from models.task import Task
from schemas.event_schemas import TaskStatusChangedEvent


# Setup clean worker logger
class WorkerLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        return f"{timestamp} [{record.levelname}] [worker] {record.getMessage()}"


root_logger = logging.getLogger()
root_logger.setLevel(logging.INFO)
for h in list(root_logger.handlers):
    root_logger.removeHandler(h)

console_handler = logging.StreamHandler(sys.stdout)
console_handler.setLevel(logging.INFO)
console_handler.setFormatter(WorkerLogFormatter())
root_logger.addHandler(console_handler)

logger = logging.getLogger("worker")

# Controlled failure simulation toggle for DLQ testing
SIMULATE_FAILURE: bool = os.getenv("SIMULATE_FAILURE", "false").lower() in ("true", "1", "yes")


# ---------------------------------------------------------------------------
# SQS Worker Client
# ---------------------------------------------------------------------------
class SQSWorkerClient:
    def __init__(self) -> None:
        self.queue_name = settings.SQS_QUEUE_NAME
        self.dlq_name = settings.SQS_DLQ_NAME
        self.endpoint_url = (
            settings.SQS_ENDPOINT_URL
            or settings.AWS_ENDPOINT_URL
            or "http://floci:4566"
        )
        self.region_name = settings.AWS_REGION or "us-east-1"

        self._queue_url: Optional[str] = None
        self._dlq_url: Optional[str] = None

        boto_config = Config(
            retries={"max_attempts": 3, "mode": "standard"},
        )

        self._client = boto3.client(
            "sqs",
            endpoint_url=self.endpoint_url,
            region_name=self.region_name,
            config=boto_config,
        )

    def _fix_url(self, url: Optional[str]) -> Optional[str]:
        if not url:
            return url
        if "localhost" in self.endpoint_url and "floci:4566" in url:
            return url.replace("floci:4566", "localhost:4566")
        return url

    def ensure_queues_and_dlq(self) -> tuple[str, str]:
        # 1. Resolve or create DLQ
        try:
            dlq_res = self._client.get_queue_url(QueueName=self.dlq_name)
            self._dlq_url = self._fix_url(dlq_res["QueueUrl"])
        except ClientError:
            dlq_res = self._client.create_queue(QueueName=self.dlq_name)
            self._dlq_url = self._fix_url(dlq_res["QueueUrl"])

        dlq_attr = self._client.get_queue_attributes(
            QueueUrl=self._dlq_url,
            AttributeNames=["QueueArn"],
        )
        dlq_arn = dlq_attr["Attributes"]["QueueArn"]

        # 2. Redrive policy: move to DLQ after SQS_MAX_RECEIVE_COUNT failures
        redrive_policy = json.dumps({
            "deadLetterTargetArn": dlq_arn,
            "maxReceiveCount": settings.SQS_MAX_RECEIVE_COUNT,
        })

        # 3. Create or update main queue
        try:
            main_res = self._client.get_queue_url(QueueName=self.queue_name)
            self._queue_url = self._fix_url(main_res["QueueUrl"])
            self._client.set_queue_attributes(
                QueueUrl=self._queue_url,
                Attributes={
                    "RedrivePolicy": redrive_policy,
                    "VisibilityTimeout": str(settings.SQS_VISIBILITY_TIMEOUT),
                },
            )
        except ClientError:
            main_res = self._client.create_queue(
                QueueName=self.queue_name,
                Attributes={
                    "RedrivePolicy": redrive_policy,
                    "VisibilityTimeout": str(settings.SQS_VISIBILITY_TIMEOUT),
                },
            )
            self._queue_url = self._fix_url(main_res["QueueUrl"])

        logger.info("SQS queues initialized: Main=%s | DLQ=%s", self._queue_url, self._dlq_url)
        return self._queue_url, self._dlq_url

    def get_main_queue_url(self) -> str:
        if not self._queue_url:
            self.ensure_queues_and_dlq()
        return self._queue_url  # type: ignore

    def receive_messages(self) -> list[dict[str, Any]]:
        try:
            url = self.get_main_queue_url()
            resp = self._client.receive_message(
                QueueUrl=url,
                MaxNumberOfMessages=10,
                WaitTimeSeconds=settings.SQS_WAIT_TIME_SECONDS,
                VisibilityTimeout=settings.SQS_VISIBILITY_TIMEOUT,
                AttributeNames=["ApproximateReceiveCount"],
                MessageAttributeNames=["All"],
            )
            return resp.get("Messages", [])
        except ClientError as e:
            logger.error("Error receiving messages from SQS: %s", e)
            return []

    def delete_message(self, receipt_handle: str) -> bool:
        try:
            url = self.get_main_queue_url()
            self._client.delete_message(QueueUrl=url, ReceiptHandle=receipt_handle)
            return True
        except Exception as e:
            logger.error("Failed to delete message from SQS: %s", e)
            return False


# ---------------------------------------------------------------------------
# Idempotent Event Handlers
# ---------------------------------------------------------------------------

async def _is_already_processed(session: AsyncSession, event_id: str) -> bool:
    stmt = select(ProcessedEvent).where(ProcessedEvent.event_id == event_id)
    res = await session.execute(stmt)
    return res.scalar_one_or_none() is not None


async def handle_task_status_changed(event: TaskStatusChangedEvent, session: AsyncSession) -> None:
    # 1. Controlled failure simulation for DLQ verification
    if SIMULATE_FAILURE:
        raise RuntimeError(f"Simulated failure for event {event.event_id} on task {event.resource_id}")

    # 2. Idempotency guard: prevent duplicate writes if message was redelivered
    if await _is_already_processed(session, event.event_id):
        logger.info("[IDEMPOTENCY] Duplicate event %s detected. Skipping activity creation.", event.event_id)
        return

    # Extract event data payload
    data = event.data or {}
    project_id_str = data.get("project_id")
    task_title = data.get("task_title")
    from_status = data.get("from_status") or data.get("previous_status", "")
    to_status = data.get("to_status") or data.get("new_status", "")
    user_id_str = data.get("user_id")
    user_name = data.get("user_name", "Team Member")

    # If missing in data, fallback to querying DB
    if not project_id_str or not task_title:
        stmt = select(Task).where(Task.id == UUID(event.resource_id))
        result = await session.execute(stmt)
        task_record = result.scalar_one_or_none()
        if task_record:
            project_id_str = str(task_record.project_id)
            task_title = task_record.title
            to_status = to_status or task_record.status
        else:
            logger.warning("Task %s not found in database; using defaults for activity log", event.resource_id)
            project_id_str = str(uuid.uuid4())
            task_title = "Unknown Task"

    # 3. Create ProjectActivity record in PostgreSQL
    activity = ProjectActivity(
        project_id=UUID(project_id_str),
        task_id=UUID(event.resource_id),
        task_title=task_title,
        user_id=UUID(user_id_str) if user_id_str else None,
        user_name=user_name,
        from_status=from_status,
        to_status=to_status,
        created_at=event.timestamp,
    )
    session.add(activity)

    # 4. Record event in processed_events table in the SAME transaction
    processed = ProcessedEvent(
        event_id=event.event_id,
        event_type=event.event_type,
        resource_id=event.resource_id,
    )
    session.add(processed)

    # 5. Commit atomically
    await session.commit()
    logger.info(
        "==> [HANDLER:task.status_changed] Recorded activity for Task '%s' (%s -> %s) by %s",
        task_title,
        from_status,
        to_status,
        user_name,
    )


HANDLERS = {
    "task.status_changed": handle_task_status_changed,
}


# ---------------------------------------------------------------------------
# Message Dispatcher
# ---------------------------------------------------------------------------

class DispatchStatus:
    def __init__(self, success: bool, should_delete: bool, reason: str = ""):
        self.success = success
        self.should_delete = should_delete
        self.reason = reason


async def dispatch_message(raw_body: str, session: AsyncSession) -> DispatchStatus:
    try:
        data = json.loads(raw_body)
    except Exception as e:
        logger.warning("Malformed JSON received: %s. Discarding message.", e)
        return DispatchStatus(success=False, should_delete=True, reason="Malformed JSON")

    try:
        event = TaskStatusChangedEvent.model_validate(data)
    except ValidationError as err:
        logger.warning("Invalid event schema: %s. Discarding message.", err)
        return DispatchStatus(success=False, should_delete=True, reason="Invalid schema")

    handler = HANDLERS.get(event.event_type)
    if not handler:
        logger.warning("Unrecognized event_type '%s'. Discarding.", event.event_type)
        return DispatchStatus(success=True, should_delete=True, reason="Unrecognized event")

    try:
        await handler(event, session)
        return DispatchStatus(success=True, should_delete=True, reason="Success")
    except Exception as e:
        return DispatchStatus(success=False, should_delete=False, reason=str(e))


# ---------------------------------------------------------------------------
# Long-Poll Consumer Loop
# ---------------------------------------------------------------------------

async def run_consumer() -> None:
    logger.info("Starting Team Hub SQS Consumer Worker...")
    sqs_client = SQSWorkerClient()
    session_factory = async_session_factory

    try:
        main_url, _ = sqs_client.ensure_queues_and_dlq()
    except Exception as e:
        logger.warning("Could not pre-configure queues: %s. Retrying during poll.", e)
        main_url = sqs_client.get_main_queue_url()

    logger.info(
        "Worker active. Polling '%s' (WaitTime=%ss, VisibilityTimeout=%ss, MaxRetries=%s)",
        main_url,
        settings.SQS_WAIT_TIME_SECONDS,
        settings.SQS_VISIBILITY_TIMEOUT,
        settings.SQS_MAX_RECEIVE_COUNT,
    )

    running = True

    def _stop(*_: Any) -> None:
        nonlocal running
        logger.info("Worker stop requested.")
        running = False

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, _stop)
        except (AttributeError, ValueError):
            pass

    while running:
        try:
            messages = await asyncio.to_thread(sqs_client.receive_messages)
            if not messages:
                await asyncio.sleep(0.05)
                continue

            for msg in messages:
                message_id = msg.get("MessageId", "unknown")
                receipt_handle = msg.get("ReceiptHandle")
                body = msg.get("Body", "{}")
                receive_count = int(msg.get("Attributes", {}).get("ApproximateReceiveCount", "1"))
                max_retries = settings.SQS_MAX_RECEIVE_COUNT

                logger.info(
                    "--> Incoming Event Received [MessageId: %s] | Processing Attempt %s of %s",
                    message_id,
                    receive_count,
                    max_retries,
                )

                async with session_factory() as session:
                    status = await dispatch_message(raw_body=body, session=session)

                # Acknowledge & delete ONLY if successfully processed
                if status.should_delete and receipt_handle:
                    await asyncio.to_thread(sqs_client.delete_message, receipt_handle)
                    logger.info(
                        "[SUCCESS] Event processed and deleted from SQS (Attempt %s of %s) [MessageId: %s]",
                        receive_count,
                        max_retries,
                        message_id,
                    )
                else:
                    logger.error(
                        "[FAILED] Attempt %s of %s failed! Reason: %s",
                        receive_count,
                        max_retries,
                        status.reason,
                    )
                    if receive_count >= max_retries:
                        logger.error(
                            "[DLQ REDRIVE] Maximum retry limit (%s) reached! SQS will now move Message %s to DLQ.",
                            max_retries,
                            message_id,
                        )
                    else:
                        logger.warning(
                            "[RETRY SCHEDULED] Message NOT deleted. SQS will retry after %ss visibility timeout.",
                            settings.SQS_VISIBILITY_TIMEOUT,
                        )

        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.error("Consumer loop error: %s. Pausing 2 seconds.", e)
            await asyncio.sleep(2)

    logger.info("Worker stopped cleanly.")


if __name__ == "__main__":
    asyncio.run(run_consumer())
