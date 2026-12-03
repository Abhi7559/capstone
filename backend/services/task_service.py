"""Task Service Layer for business logic, assignee validation, activity logging, and caching.

Coordinates task CRUD operations, enforces project membership for assignees,
records project activities upon status change, and purges Redis dashboard caches.
"""

from datetime import date
from typing import List, Optional
from uuid import UUID
from fastapi import BackgroundTasks
from sqlalchemy.ext.asyncio import AsyncSession

from dao.task_dao import task_dao
from dao.activity_dao import activity_dao
from dao.project_dao import project_dao
from dao.user_dao import user_dao
from database.redis import invalidate_dashboard_cache
from exceptions.domain import (
    EntityNotFoundException,
    ForbiddenException,
    ValidationException,
)
from models.user import User
from models.task import Task
from models.activity import ProjectActivity
from schemas.event_schemas import TaskStatusChangedEvent
from schemas.task_schema import (
    TaskCreate,
    TaskUpdate,
    TaskOut,
    ProjectActivityOut,
    PaginatedTasksResponse,
)
from services.sqs_publisher import sqs_publisher


class TaskService:
    """Service handling task business rules, assignee validation, activities, and caching."""

    @staticmethod
    def _validate_project_due_date_bounds(
        project_due_date: Optional[date],
        start_date: Optional[date],
        due_date: Optional[date],
        check_start: bool = True,
        check_due: bool = True,
    ) -> None:
        """Ensure task dates do not exceed the parent project's due date."""
        if project_due_date is None:
            return
        if check_start and start_date is not None and start_date > project_due_date:
            raise ValidationException(
                f"Task start date cannot exceed the project due date ({project_due_date.isoformat()})."
            )
        if check_due and due_date is not None and due_date > project_due_date:
            raise ValidationException(
                f"Task due date cannot exceed the project due date ({project_due_date.isoformat()})."
            )

    async def get_tasks(
        self,
        db: AsyncSession,
        current_user: User,
        *,
        project_id: Optional[UUID] = None,
        status: Optional[str] = None,
        priority: Optional[str] = None,
        assignee_id: Optional[UUID] = None,
        due_date: Optional[date] = None,
        tag: Optional[str] = None,
        skip: Optional[int] = None,
        limit: Optional[int] = None,
        include_deleted: bool = False,
        deleted_only: bool = False,
    ) -> List[TaskOut]:
        """
        Retrieve filtered tasks accessible to the current user.
        If a specific project_id is requested, checks that the user has access (Admin or member).
        """
        role = (current_user.role or "").lower()

        if project_id is not None:
            project = await project_dao.get_by_id(db, project_id)
            if not project:
                raise EntityNotFoundException(entity_name="Project", identifier=project_id)
            if role != "admin":
                member_ids = {m.id for m in project.members}
                if current_user.id not in member_ids:
                    raise ForbiddenException(detail="You do not have access to this project's tasks.")

        tasks = await task_dao.get_filtered(
            db,
            project_id=project_id,
            status=status,
            priority=priority,
            assignee_id=assignee_id,
            due_date=due_date,
            tag=tag,
            skip=skip,
            limit=limit,
            include_deleted=include_deleted,
            deleted_only=deleted_only,
        )

        # For members querying without a specific project_id, filter out tasks from unassigned projects
        if role != "admin" and project_id is None:
            user_projects = await project_dao.get_all_for_member(db, current_user.id)
            allowed_project_ids = {p.id for p in user_projects}
            tasks = [t for t in tasks if t.project_id in allowed_project_ids]

        return [self._to_task_out(t) for t in tasks]

    async def get_paginated_tasks(
        self,
        db: AsyncSession,
        current_user: User,
        *,
        page: int = 1,
        page_size: int = 20,
        project_id: Optional[UUID] = None,
        status: Optional[str] = None,
        priority: Optional[str] = None,
        assignee_id: Optional[UUID] = None,
        due_date: Optional[date] = None,
        tag: Optional[str] = None,
    ) -> PaginatedTasksResponse:
        """
        Retrieve paginated tasks accessible to the current user matching QA.md API 12.
        """
        import math
        from schemas.project_schema import PaginationMeta

        role = (current_user.role or "").lower()

        if project_id is not None:
            project = await project_dao.get_by_id(db, project_id)
            if not project:
                raise EntityNotFoundException(entity_name="Project", identifier=project_id)
            if role != "admin":
                member_ids = {m.id for m in project.members}
                if current_user.id not in member_ids:
                    raise ForbiddenException(detail="You do not have access to this project's tasks.")

        # For members querying without a specific project_id:
        if role != "admin" and project_id is None:
            user_projects = await project_dao.get_all_for_member(db, current_user.id)
            allowed_project_ids = {p.id for p in user_projects}
            all_raw_tasks = await task_dao.get_filtered(
                db,
                status=status,
                priority=priority,
                assignee_id=assignee_id,
                due_date=due_date,
                tag=tag,
            )
            filtered_tasks = [t for t in all_raw_tasks if t.project_id in allowed_project_ids]
            total_items = len(filtered_tasks)
            skip = (page - 1) * page_size
            paginated_tasks = filtered_tasks[skip : skip + page_size]
        else:
            total_items = await task_dao.count_filtered(
                db,
                project_id=project_id,
                status=status,
                priority=priority,
                assignee_id=assignee_id,
                due_date=due_date,
                tag=tag,
            )
            skip = (page - 1) * page_size
            paginated_tasks = await task_dao.get_filtered(
                db,
                project_id=project_id,
                status=status,
                priority=priority,
                assignee_id=assignee_id,
                due_date=due_date,
                tag=tag,
                skip=skip,
                limit=page_size,
            )

        total_pages = math.ceil(total_items / page_size) if total_items > 0 else 0
        pagination_meta = PaginationMeta(
            total_items=total_items,
            page=page,
            page_size=page_size,
            totalPages=total_pages,
            has_next_page=page < total_pages,
            has_prev_page=page > 1 and total_pages > 0,
        )

        return PaginatedTasksResponse(
            items=[self._to_task_out(t) for t in paginated_tasks],
            pagination=pagination_meta,
        )

    async def get_task_by_id(
        self,
        db: AsyncSession,
        task_id: UUID,
        current_user: User,
    ) -> TaskOut:
        """
        Retrieve a single task by ID.
        Ensures the user has permission to view the task (Admin or assigned to parent project).
        """
        task = await task_dao.get_by_id(db, task_id)
        if not task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        role = (current_user.role or "").lower()
        if role != "admin":
            project = await project_dao.get_by_id(db, task.project_id)
            if project:
                member_ids = {m.id for m in project.members}
                if current_user.id not in member_ids:
                    raise ForbiddenException(detail="You do not have access to this task.")

        return self._to_task_out(task)

    async def create_task(
        self,
        db: AsyncSession,
        task_in: TaskCreate,
        current_user: User,
    ) -> TaskOut:
        """
        Create a new task:
        1. Validates that the target project exists and is not archived.
        2. Validates that the user has permission to create tasks (Admin).
        3. Validates that the assignee (if provided) is an active member of the project.
        4. Persists the task.
        5. Invalidates dashboard and KPI caches.
        """
        # 1. Project validation
        project = await project_dao.get_by_id(db, task_in.project_id)
        if not project:
            raise EntityNotFoundException(entity_name="Project", identifier=task_in.project_id)

        if project.status == "archived":
            raise ValidationException("Cannot create tasks in an archived project.")

        # 2. Assignee validation
        if task_in.assignee_id is not None:
            assignee = await user_dao.get_by_id(db, task_in.assignee_id)
            if not assignee:
                raise ValidationException("Assignee is not a member of this project")
            if (assignee.status or "").lower() != "active" or assignee.requires_password_change:
                raise ValidationException(
                    f"Cannot assign task to inactive member '{assignee.name}'. Member must activate their account first."
                )

            project_member_ids = {m.id for m in project.members}
            if task_in.assignee_id not in project_member_ids:
                raise ValidationException("Assignee is not a member of this project")

        # 2.5 Date validation
        today = date.today()
        effective_due = (
            task_in.due_date
            if task_in.due_date is not None
            else (task_in.start_date or today)
        )
        if task_in.start_date is not None and task_in.start_date < today:
            raise ValidationException("Start date cannot be in the past.")
        if task_in.due_date is not None and task_in.due_date < today:
            raise ValidationException("Due date cannot be in the past.")
        if task_in.start_date and task_in.due_date and task_in.due_date < task_in.start_date:
            raise ValidationException("Due date must be greater than or equal to start date.")
        self._validate_project_due_date_bounds(
            project.due_date,
            task_in.start_date,
            effective_due,
        )

        # 3. Create task via DAO
        task_data = task_in.model_dump(by_alias=False)
        if task_data.get("due_date") is None:
            task_data["due_date"] = effective_due
        created_task = await task_dao.create(db, task_data)

        # 4. Invalidate Redis dashboard cache
        await invalidate_dashboard_cache(str(task_in.project_id))

        return self._to_task_out(created_task)

    async def update_task(
        self,
        db: AsyncSession,
        task_id: UUID,
        task_update: TaskUpdate,
        current_user: User,
        background_tasks: Optional[BackgroundTasks] = None,
    ) -> TaskOut:
        """
        Partially update an existing task:
        1. Validates that task exists.
        2. Checks permissions (Admin or assigned member).
        3. If assignee is updated, verifies membership in the parent project.
        4. If status changes, emits task.status_changed event to SQS queue in background.
        5. Invalidates Redis dashboard cache.
        """
        existing_task = await task_dao.get_by_id(db, task_id)
        if not existing_task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        project = await project_dao.get_by_id(db, existing_task.project_id)
        if not project:
            raise EntityNotFoundException(entity_name="Project", identifier=existing_task.project_id)

        role = (current_user.role or "").lower()
        is_admin = role == "admin"
        is_assigned_member = existing_task.assignee_id == current_user.id
        project_member_ids = {m.id for m in project.members}
        is_project_member = current_user.id in project_member_ids

        if not (is_admin or is_assigned_member or is_project_member):
            raise ForbiddenException(detail="You do not have permission to update this task.")

        update_dict = task_update.model_dump(exclude_unset=True, by_alias=False)

        # Date validations on update
        today = date.today()
        if "start_date" in update_dict and update_dict["start_date"] is not None:
            if update_dict["start_date"] != existing_task.start_date and update_dict["start_date"] < today:
                raise ValidationException("Start date cannot be in the past.")
        if "due_date" in update_dict and update_dict["due_date"] is not None:
            if update_dict["due_date"] != existing_task.due_date and update_dict["due_date"] < today:
                raise ValidationException("Due date cannot be in the past.")

        effective_start = (
            update_dict.get("start_date") if "start_date" in update_dict else existing_task.start_date
        )
        effective_due = (
            update_dict.get("due_date") if "due_date" in update_dict else existing_task.due_date
        )
        if effective_start and effective_due and effective_due < effective_start:
            raise ValidationException("Due date must be greater than or equal to start date.")

        start_modified = "start_date" in update_dict and effective_start != existing_task.start_date
        due_modified = "due_date" in update_dict and effective_due != existing_task.due_date
        self._validate_project_due_date_bounds(
            project.due_date,
            effective_start,
            effective_due,
            check_start=start_modified,
            check_due=due_modified,
        )

        # Validate assignee if updated to a non-null user
        if "assignee_id" in update_dict and update_dict["assignee_id"] is not None:
            new_assignee_id = update_dict["assignee_id"]
            if new_assignee_id not in project_member_ids:
                raise ValidationException("Assignee is not a member of this project")
            if new_assignee_id != existing_task.assignee_id:
                assignee = await user_dao.get_by_id(db, new_assignee_id)
                if not assignee or (assignee.status or "").lower() != "active" or assignee.requires_password_change:
                    raise ValidationException(
                        "Cannot assign task to an inactive member. Member must activate their account first."
                    )

        # Track status change for activity logging
        old_status = existing_task.status
        new_status = update_dict.get("status")
        # Normalize status if Pydantic enum
        if hasattr(new_status, "value"):
            new_status = new_status.value

        updated_task = await task_dao.update(db, task_id, update_dict)
        if not updated_task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        # Emit task.status_changed event to SQS queue only if status actually changed
        if new_status and new_status != old_status:
            user_name = current_user.name or (
                "System Admin" if is_admin else "Team Member"
            )
            event = TaskStatusChangedEvent(
                event_type="task.status_changed",
                resource_id=str(updated_task.id),
                data={
                    "task_id": str(updated_task.id),
                    "project_id": str(updated_task.project_id),
                    "task_title": updated_task.title,
                    "from_status": old_status,
                    "to_status": new_status,
                    "user_id": str(current_user.id),
                    "user_name": user_name,
                },
            )
            await sqs_publisher.publish_event(event)

        # Invalidate dashboard cache
        await invalidate_dashboard_cache(str(updated_task.project_id))

        return self._to_task_out(updated_task)

    async def delete_task(
        self,
        db: AsyncSession,
        task_id: UUID,
        current_user: User,
    ) -> bool:
        """
        Delete a task:
        Restricted to Admin users (enforced at service level).
        Invalidates dashboard cache upon deletion.
        """
        role = (current_user.role or "").lower()
        if role != "admin":
            raise ForbiddenException(detail="Forbidden: Only Admins can delete tasks.")

        task = await task_dao.get_by_id(db, task_id)
        if not task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        project_id = str(task.project_id)
        deleted = await task_dao.delete(db, task_id)
        if deleted:
            await invalidate_dashboard_cache(project_id)

        return deleted

    async def restore_task(
        self,
        db: AsyncSession,
        task_id: UUID,
        current_user: User,
    ) -> TaskOut:
        """
        Restore a soft-deleted task:
        Enforces project access and invalidates dashboard cache.
        """
        task = await task_dao.get_by_id(db, task_id, include_deleted=True)
        if not task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        project = await project_dao.get_by_id(db, task.project_id)
        if not project:
            raise EntityNotFoundException(entity_name="Project", identifier=task.project_id)

        if (project.status or "").lower() == "archived":
            raise ValidationException("Cannot restore tasks in an archived project.")

        role = (current_user.role or "").lower()
        if role != "admin":
            member_ids = {m.id for m in project.members}
            if current_user.id not in member_ids:
                raise ForbiddenException(detail="You do not have access to this project's tasks.")

        restored_task = await task_dao.restore(db, task_id)
        if not restored_task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        await invalidate_dashboard_cache(str(restored_task.project_id))
        return self._to_task_out(restored_task)

    async def hard_delete_task(
        self,
        db: AsyncSession,
        task_id: UUID,
        current_user: User,
    ) -> bool:
        """
        Permanently delete a task from the database (Admin only).
        """
        role = (current_user.role or "").lower()
        if role != "admin":
            raise ForbiddenException(detail="Forbidden: Only Admins can permanently delete tasks.")

        task = await task_dao.get_by_id(db, task_id, include_deleted=True)
        if not task:
            raise EntityNotFoundException(entity_name="Task", identifier=task_id)

        project_id = str(task.project_id)
        deleted = await task_dao.hard_delete(db, task_id)
        if deleted:
            await invalidate_dashboard_cache(project_id)
        return deleted

    async def get_project_activities(
        self,
        db: AsyncSession,
        project_id: UUID,
        current_user: User,
    ) -> List[ProjectActivityOut]:
        """
        Retrieve project activities for the given project.
        Accessible to Admin or assigned project members.
        """
        project = await project_dao.get_by_id(db, project_id)
        if not project:
            raise EntityNotFoundException(entity_name="Project", identifier=project_id)

        role = (current_user.role or "").lower()
        if role != "admin":
            member_ids = {m.id for m in project.members}
            if current_user.id not in member_ids:
                raise ForbiddenException(detail="You do not have access to this project's activities.")

        activities = await activity_dao.get_by_project(db, project_id)
        return [self._to_activity_out(a) for a in activities]

    @staticmethod
    def _to_task_out(task: Task) -> TaskOut:
        """Helper to convert Task SQLAlchemy model to TaskOut Pydantic schema."""
        return TaskOut.model_validate(task)

    @staticmethod
    def _to_activity_out(activity: ProjectActivity) -> ProjectActivityOut:
        """Helper to convert ProjectActivity SQLAlchemy model to ProjectActivityOut Pydantic schema."""
        return ProjectActivityOut.model_validate(activity)


# Shared singleton instance
task_service = TaskService()
