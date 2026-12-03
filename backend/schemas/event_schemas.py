import uuid
from datetime import datetime, timezone
from typing import Optional, Dict, Any
from uuid import UUID
from pydantic import BaseModel, Field


class TaskStatusChangedEvent(BaseModel):
    """
    Typed domain event payload emitted when a task status changes.
    Contains event_type, resource_id, timestamp, event_id, and data context dictionary.
    """
    event_type: str = Field(
        default="task.status_changed",
        description="Event classification identifier",
    )
    resource_id: str = Field(
        ...,
        description="Target task UUID as string",
    )
    timestamp: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc),
        description="UTC timestamp when the event was generated",
    )
    event_id: str = Field(
        default_factory=lambda: str(uuid.uuid4()),
        description="Globally unique identifier for duplicate detection / idempotency",
    )
    data: Dict[str, Any] = Field(
        default_factory=dict,
        description="Event context payload containing task_id, project_id, task_title, from_status, to_status, user_id, user_name",
    )

    model_config = {
        "json_encoders": {
            datetime: lambda dt: dt.isoformat(),
            UUID: lambda u: str(u),
        }
    }
