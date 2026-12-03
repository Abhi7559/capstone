from datetime import date
from typing import List, Optional, Union
from uuid import UUID
import uuid as uuid_pkg
from fastapi import APIRouter, BackgroundTasks, Depends, File, Query, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from dependencies.auth import get_current_user
from dependencies.db import get_db
from exceptions.domain import EntityNotFoundException, ValidationException
from models.user import User
from schemas.task_schema import TaskCreate, TaskUpdate, TaskOut, PaginatedTasksResponse, TaskDeleteResponse
from services.task_service import task_service
from services.storage_service import storage_service

router = APIRouter()


# ============================================================================
# API 12: List Tasks (with QA.md Pagination & Multi-filtering)
# ============================================================================
@router.get(
    "",
    response_model=Union[PaginatedTasksResponse, List[TaskOut]],
    status_code=status.HTTP_200_OK,
    summary="List Tasks",
    description="Retrieves tasks accessible to the current user with pagination and optional filtering by project, status, assignee, or priority.",
)
async def list_tasks(
    page: Optional[int] = Query(None, ge=1, description="Page number (1-based)"),
    page_size: Optional[int] = Query(None, alias="pageSize", ge=1, le=100, description="Page size"),
    project_id: Optional[UUID] = Query(None, alias="projectId", description="Filter by project UUID"),
    status_filter: Optional[str] = Query(None, alias="status", description="Filter by task status"),
    priority: Optional[str] = Query(None, description="Filter by priority"),
    assignee_id: Optional[UUID] = Query(None, alias="assigneeId", description="Filter by assignee UUID"),
    due_date: Optional[date] = Query(None, alias="dueDate", description="Filter by due date (YYYY-MM-DD)"),
    tag: Optional[str] = Query(None, description="Filter tasks by tag"),
    include_deleted: bool = Query(False, alias="includeDeleted", include_in_schema=False),
    deleted_only: bool = Query(False, alias="deletedOnly", include_in_schema=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Union[PaginatedTasksResponse, List[TaskOut]]:
    """
    List tasks accessible to the current user:
    - If `page` or `pageSize` is passed, returns QA.md standard paginated envelope:
      { items: [...], pagination: { totalItems, page, pageSize, totalPages, hasNextPage, hasPrevPage } }
    - Otherwise returns flat List[TaskOut] for frontend hooks and Kanban boards.
    """
    if page is not None or page_size is not None:
        effective_page = page or 1
        effective_page_size = page_size or 20
        return await task_service.get_paginated_tasks(
            db=db,
            current_user=current_user,
            page=effective_page,
            page_size=effective_page_size,
            project_id=project_id,
            status=status_filter,
            priority=priority,
            assignee_id=assignee_id,
            due_date=due_date,
            tag=tag,
        )

    return await task_service.get_tasks(
        db=db,
        current_user=current_user,
        project_id=project_id,
        status=status_filter,
        priority=priority,
        assignee_id=assignee_id,
        due_date=due_date,
        tag=tag,
        include_deleted=include_deleted,
        deleted_only=deleted_only,
    )


# ============================================================================
# API 13: Create Task
# ============================================================================
@router.post(
    "",
    response_model=TaskOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create Task",
    description="Creates a task within a project, validates the assignee's project membership, and invalidates affected dashboard caches.",
)
async def create_task(
    payload: TaskCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskOut:
    """
    Creates a new task.
    - Validates project existence.
    - If assigneeId is provided, validates that the assignee is an active member of the project.
    - Emits cache invalidation on success.
    """
    return await task_service.create_task(
        db=db,
        task_in=payload,
        current_user=current_user,
    )


# ============================================================================
# API 14: Get Task Details
# ============================================================================
@router.get(
    "/{id}",
    response_model=TaskOut,
    status_code=status.HTTP_200_OK,
    summary="Get Task Details",
    description="Retrieves full task details by its UUID.",
)
async def get_task_by_id(
    id: UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskOut:
    """
    Retrieve task details by ID.
    - Admins can view any task.
    - Members can only view tasks belonging to their assigned projects.
    - Returns 404 if not found, 403 if unauthorized.
    """
    return await task_service.get_task_by_id(
        db=db,
        task_id=id,
        current_user=current_user,
    )


# ============================================================================
# API 15: Update Task
# ============================================================================
@router.patch(
    "/{id}",
    response_model=TaskOut,
    status_code=status.HTTP_200_OK,
    summary="Update Task",
    description="Partially updates task details. Changing status records a project activity and invalidates affected dashboard caches.",
)
async def update_task(
    id: UUID,
    payload: TaskUpdate,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskOut:
    """
    Partially update task:
    - Status changes trigger an event-driven task.status_changed message via SQS.
    - If assigneeId is provided, validates project membership.
    - Invalidates relevant Redis dashboard cache on success.
    """
    return await task_service.update_task(
        db=db,
        task_id=id,
        task_update=payload,
        current_user=current_user,
        background_tasks=background_tasks,
    )


# ============================================================================
# API 16: Delete Task (Soft-delete or Permanent)
# ============================================================================
@router.delete(
    "/{id}",
    response_model=TaskDeleteResponse,
    status_code=status.HTTP_200_OK,
    summary="Delete Task",
    description="Deletes a task and its related activity records. Restricted to Admin users.",
)
async def delete_task(
    id: UUID,
    permanent: bool = Query(False, include_in_schema=False),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskDeleteResponse:
    """
    Deletes a task:
    - Standard delete performs soft-delete (is_deleted = True).
    - If permanent=True, removes the record permanently.
    - Only workspace Admins are permitted to delete tasks (403 Forbidden for members).
    """
    if permanent:
        await task_service.hard_delete_task(
            db=db,
            task_id=id,
            current_user=current_user,
        )
        return TaskDeleteResponse(
            success=True,
            message="Task permanently deleted successfully.",
        )

    await task_service.delete_task(
        db=db,
        task_id=id,
        current_user=current_user,
    )
    return TaskDeleteResponse(
        success=True,
        message="Task deleted successfully.",
    )


# ============================================================================
# API 17: Restore Soft-Deleted Task
# ============================================================================
@router.post(
    "/{id}/restore",
    response_model=TaskOut,
    status_code=status.HTTP_200_OK,
    summary="Restore Task",
    description="Restores a soft-deleted task back to its active column on the Kanban board.",
)
async def restore_task(
    id: UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> TaskOut:
    """
    Restores a soft-deleted task:
    - Sets is_deleted = False.
    - Returns the restored task and refreshes cache.
    """
    return await task_service.restore_task(
        db=db,
        task_id=id,
        current_user=current_user,
    )


# ============================================================================
# API: Upload Task Attachment to S3
# ============================================================================
@router.post(
    "/{id}/attachment",
    status_code=status.HTTP_201_CREATED,
    summary="Upload Task Attachment to S3",
    description="Uploads a task attachment to S3 and updates task metadata in PostgreSQL. Only workspace Admin or the assigned member can upload.",
)
async def upload_task_attachment(
    id: UUID,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from dao.task_dao import task_dao
    from exceptions.domain import ForbiddenException

    raw_task = await task_dao.get_by_id(db, id)
    if not raw_task:
        raise EntityNotFoundException("Task", id)

    # RBAC: Only Admin or the task's assigned member can upload attachments
    is_admin = (current_user.role or "").lower() == "admin"
    is_assignee = raw_task.assignee_id == current_user.id
    if not (is_admin or is_assignee):
        raise ForbiddenException("Only the workspace Admin or the assigned member can upload attachments to this task.")

    filename = file.filename or "attachment"
    clean_filename = filename.replace("/", "_").replace("\\", "_")
    unique_prefix = str(uuid_pkg.uuid4())[:8]
    s3_key = f"tasks/{id}/{unique_prefix}-{clean_filename}"

    file_bytes = await file.read()
    if not file_bytes:
        raise ValidationException("Cannot upload an empty file.")

    content_type = file.content_type or "application/octet-stream"

    # 1. Upload to S3 non-blockingly
    await storage_service.put_object(
        key=s3_key,
        data=file_bytes,
        content_type=content_type,
        metadata={"uploaded_by": str(current_user.id), "original_name": clean_filename},
    )

    # 2. Update task record in PostgreSQL
    if raw_task.attachment_key and raw_task.attachment_key != s3_key:
        try:
            await storage_service.delete_object(raw_task.attachment_key)
        except Exception:
            pass
    raw_task.attachment_key = s3_key
    raw_task.attachment_name = clean_filename
    await db.commit()
    await db.refresh(raw_task)

    updated_task = await task_service.get_task_by_id(db=db, task_id=id, current_user=current_user)
    task_dict = TaskOut.model_validate(updated_task).model_dump(mode="json")

    return {
        "status": "success",
        "message": "Attachment uploaded successfully",
        "attachment": {
            "key": s3_key,
            "filename": clean_filename,
            "content_type": content_type,
            "size_bytes": len(file_bytes),
        },
        "task": task_dict,
        **task_dict,
    }


# ============================================================================
# API: Download Task Attachment via S3 Presigned URL
# ============================================================================
@router.get(
    "/{id}/attachment/download",
    status_code=status.HTTP_200_OK,
    summary="Get Attachment Presigned Download URL",
    description="Generates a temporary signed S3 URL allowing the user to download the attachment directly.",
)
async def download_task_attachment(
    id: UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from dao.task_dao import task_dao
    raw_task = await task_dao.get_by_id(db, id)
    if not raw_task or not raw_task.attachment_key:
        raise EntityNotFoundException("Attachment", id)

    filename = raw_task.attachment_name or "attachment"
    disposition = f'attachment; filename="{filename}"'

    download_url = await storage_service.generate_presigned_download_url(
        key=raw_task.attachment_key,
        expires_in=300,
        response_content_disposition=disposition,
    )

    size_bytes = None
    content_type = "application/octet-stream"
    try:
        head_data = await storage_service.head_object(raw_task.attachment_key)
        size_bytes = head_data.get("content_length")
        content_type = head_data.get("content_type", content_type)
    except Exception:
        pass

    return {
        "status": "success",
        "task_id": str(id),
        "filename": filename,
        "key": raw_task.attachment_key,
        "content_type": content_type,
        "size_bytes": size_bytes,
        "download_url": download_url,
        "expires_in": 300,
    }


# ============================================================================
# API: Delete Task Attachment
# ============================================================================
@router.delete(
    "/{id}/attachment",
    status_code=status.HTTP_200_OK,
    summary="Delete Task Attachment",
    description="Deletes the attachment from S3 and clears the reference in PostgreSQL. Only workspace Admin or the assigned member can delete.",
)
async def delete_task_attachment(
    id: UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from dao.task_dao import task_dao
    from exceptions.domain import ForbiddenException

    raw_task = await task_dao.get_by_id(db, id)
    if not raw_task:
        raise EntityNotFoundException("Task", id)

    # RBAC: Only Admin or the task's assigned member can delete attachments
    is_admin = (current_user.role or "").lower() == "admin"
    is_assignee = raw_task.assignee_id == current_user.id
    if not (is_admin or is_assignee):
        raise ForbiddenException("Only the workspace Admin or the assigned member can delete attachments from this task.")

    deleted_key = raw_task.attachment_key
    deleted_filename = raw_task.attachment_name

    if raw_task.attachment_key:
        await storage_service.delete_object(raw_task.attachment_key)
        raw_task.attachment_key = None
        raw_task.attachment_name = None
        await db.commit()
        await db.refresh(raw_task)

    updated_task = await task_service.get_task_by_id(db=db, task_id=id, current_user=current_user)
    task_dict = TaskOut.model_validate(updated_task).model_dump(mode="json")

    return {
        "status": "success",
        "message": "Attachment deleted successfully from S3 and database",
        "deleted_attachment": {
            "key": deleted_key,
            "filename": deleted_filename,
        },
        "task": task_dict,
        **task_dict,
    }
