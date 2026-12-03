import asyncio
import json
import logging
from typing import Optional
import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from core.config import settings
from schemas.event_schemas import TaskStatusChangedEvent

logger = logging.getLogger("teamhub.sqs")


class SQSEventPublisher:
    """
    SQS Event Publisher for asynchronous event-driven task notifications.
    Encapsulates queue creation, DLQ binding, and message publishing.
    """

    def __init__(
        self,
        queue_name: Optional[str] = None,
        dlq_name: Optional[str] = None,
        endpoint_url: Optional[str] = None,
        region_name: Optional[str] = None,
    ) -> None:
        self.queue_name = queue_name or settings.SQS_QUEUE_NAME
        self.dlq_name = dlq_name or settings.SQS_DLQ_NAME
        self.endpoint_url = (
            endpoint_url
            or settings.SQS_ENDPOINT_URL
            or settings.AWS_ENDPOINT_URL
            or "http://floci:4566"
        )
        self.region_name = region_name or settings.AWS_REGION or "us-east-1"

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
        # If running on host and url points to floci:4566, translate to localhost:4566
        if "localhost" in self.endpoint_url and "floci:4566" in url:
            return url.replace("floci:4566", "localhost:4566")
        return url

    def ensure_queues_and_dlq(self) -> tuple[str, str]:
        """Ensure both main queue and DLQ exist and redrive policy is attached."""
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

        # 3. Create or update main queue with DLQ redrive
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

        logger.info(
            "[SQS] Queues ready: Main=%s | DLQ=%s",
            self._queue_url,
            self._dlq_url,
        )
        return self._queue_url, self._dlq_url

    def get_main_queue_url(self) -> str:
        if not self._queue_url:
            self.ensure_queues_and_dlq()
        return self._queue_url  # type: ignore

    def _sync_publish(self, body: str) -> str:
        queue_url = self.get_main_queue_url()
        response = self._client.send_message(
            QueueUrl=queue_url,
            MessageBody=body,
        )
        return response.get("MessageId", "")

    async def publish_event(self, event: TaskStatusChangedEvent) -> Optional[str]:
        """
        Publish a task status event to SQS asynchronously via asyncio.to_thread.
        Never throws unhandled exceptions to avoid disrupting the main API lifecycle.
        """
        try:
            body = event.model_dump_json()
            message_id = await asyncio.to_thread(self._sync_publish, body)
            logger.info(
                "[SQS PRODUCER] Published '%s' [event_id=%s, message_id=%s]",
                event.event_type,
                event.event_id,
                message_id,
            )
            return message_id
        except (BotoCoreError, ClientError) as err:
            logger.error("[SQS PRODUCER] AWS Client error publishing event %s: %s", event.event_id, err)
            return None
        except Exception as err:
            logger.error("[SQS PRODUCER] Unexpected error publishing event %s: %s", event.event_id, err)
            return None


sqs_publisher = SQSEventPublisher()
