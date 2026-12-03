"""Analytics Service Layer for calculating chart aggregations.

Computes task metrics formatted for Recharts:
1. Status Distribution (Pie Chart): count per task status.
2. Tasks by Assignee (Bar Chart): task count per member.
3. Completion Trend (Line Chart): continuous 7-day chronological completion trajectory.

Supports an optional `project_id` filter and enforces project access permissions.
"""

from datetime import datetime, timezone, timedelta
from typing import List, Optional
from uuid import UUID
from sqlalchemy.ext.asyncio import AsyncSession

from dao.task_dao import task_dao
from dao.project_dao import project_dao
from dao.activity_dao import activity_dao
from exceptions.domain import EntityNotFoundException, ForbiddenException
from models.user import User
from schemas.analytics_schema import (
    AnalyticsDataResponse,
    StatusDistributionItem,
    AssigneeDistributionItem,
    CompletionTrendItem,
)


class AnalyticsService:
    """Service handling task analytics and Recharts data aggregations."""

    # Frontend color palette matching utils/analyticsTransformations.ts
    STATUS_CONFIG = [
        {"key": "backlog", "name": "Backlog", "color": "#94a3b8"},
        {"key": "todo", "name": "To Do", "color": "#64748b"},
        {"key": "in_progress", "name": "In Progress", "color": "#3b82f6"},
        {"key": "done", "name": "Done", "color": "#22c55e"},
    ]

    # Distinct palette for custom columns added by users
    CUSTOM_PALETTE = [
        "#a855f7",  # purple
        "#ec4899",  # pink
        "#f59e0b",  # amber
        "#06b6d4",  # cyan
        "#10b981",  # emerald
        "#6366f1",  # indigo
        "#f97316",  # orange
        "#84cc16",  # lime
    ]

    async def get_analytics_data(
        self,
        db: AsyncSession,
        current_user: User,
        project_id: Optional[UUID] = None,
    ) -> AnalyticsDataResponse:
        """
        Compute task analytics for frontend charts:
        - Validates access if project_id is provided.
        - Scopes data to the user's assigned projects if member and project_id is omitted.
        - Assembles status distribution, assignee workloads, and 7-day completion trends.
        """
        role = (current_user.role or "").lower()
        is_admin = role == "admin"

        # 1. Scope / Permission verification
        allowed_project_ids: Optional[List[UUID]] = None

        if project_id is not None:
            project = await project_dao.get_by_id(db, project_id)
            if not project:
                raise EntityNotFoundException(entity_name="Project", identifier=project_id)

            if not is_admin:
                member_ids = {m.id for m in project.members}
                if current_user.id not in member_ids:
                    raise ForbiddenException(
                        detail="You do not have access to view analytics for this project."
                    )
        elif not is_admin:
            # Member caller without specific project: scope to assigned projects
            member_projects = await project_dao.get_all_for_member(
                db, user_id=current_user.id
            )
            allowed_project_ids = [p.id for p in member_projects]

        # 2. Status Distribution (Pie Chart)
        status_distribution = await self._calculate_status_distribution(
            db,
            project_id=project_id,
            allowed_project_ids=allowed_project_ids,
        )

        # 3. Tasks by Assignee (Bar Chart)
        tasks_by_assignee = await self._calculate_tasks_by_assignee(
            db,
            project_id=project_id,
            allowed_project_ids=allowed_project_ids,
        )

        # 4. Completion Trends (Line Chart) over last 7 days
        completion_trends = await self._calculate_completion_trends(
            db,
            project_id=project_id,
            allowed_project_ids=allowed_project_ids,
        )

        return AnalyticsDataResponse(
            status_distribution=status_distribution,
            tasks_by_assignee=tasks_by_assignee,
            completion_trends=completion_trends,
        )

    async def _calculate_status_distribution(
        self,
        db: AsyncSession,
        *,
        project_id: Optional[UUID] = None,
        allowed_project_ids: Optional[List[UUID]] = None,
    ) -> List[StatusDistributionItem]:
        """
        Aggregate task counts per status.
        Dynamically includes any custom Kanban columns configured on projects
        as well as default statuses.
        """
        db_counts = await task_dao.get_status_distribution(
            db,
            project_id=project_id,
            allowed_project_ids=allowed_project_ids,
            include_deleted=False,
        )

        # Collect configured columns from project(s)
        custom_columns_map: Dict[str, str] = {}
        if project_id is not None:
            proj = await project_dao.get_by_id(db, project_id)
            if proj and proj.kanban_columns:
                for col in proj.kanban_columns:
                    col_slug = (col.get("status") or col.get("slug") or col.get("id") or "").lower()
                    col_name = col.get("name") or col.get("label") or col_slug.replace("_", " ").title()
                    if col_slug:
                        custom_columns_map[col_slug] = col_name
        else:
            # Global or all allowed projects: aggregate column names across projects
            projects_to_check = []
            if allowed_project_ids:
                for pid in allowed_project_ids:
                    p = await project_dao.get_by_id(db, pid)
                    if p:
                        projects_to_check.append(p)
            else:
                projects_to_check = await project_dao.get_all_admin(db, limit=1000)

            for p in projects_to_check:
                if p and p.kanban_columns:
                    for col in p.kanban_columns:
                        col_slug = (col.get("status") or col.get("slug") or col.get("id") or "").lower()
                        col_name = col.get("name") or col.get("label") or col_slug.replace("_", " ").title()
                        if col_slug and col_slug not in custom_columns_map:
                            custom_columns_map[col_slug] = col_name

        slices = []
        handled_keys = set()

        # 1. First add standard statuses (preserving standard order and colors)
        for cfg in self.STATUS_CONFIG:
            key = cfg["key"]
            handled_keys.add(key)
            if key == "done":
                count = db_counts.get("done", 0) + db_counts.get("completed", 0)
                handled_keys.add("completed")
            else:
                count = db_counts.get(key, 0)

            # Use custom display name if project renamed the standard column
            display_name = custom_columns_map.get(key, cfg["name"])
            slices.append(
                StatusDistributionItem(
                    name=display_name,
                    value=count,
                    color=cfg["color"],
                )
            )

        # 2. Add custom columns defined in kanban_columns (even if count is 0 when scoped to single project)
        palette_idx = 0
        for col_slug, col_name in custom_columns_map.items():
            if col_slug not in handled_keys:
                handled_keys.add(col_slug)
                count = db_counts.get(col_slug, 0)
                color = self.CUSTOM_PALETTE[palette_idx % len(self.CUSTOM_PALETTE)]
                palette_idx += 1
                slices.append(
                    StatusDistributionItem(
                        name=col_name,
                        value=count,
                        color=color,
                    )
                )

        # 3. Add any other status existing in database tasks not covered yet
        for status_key, count in db_counts.items():
            if status_key not in handled_keys:
                handled_keys.add(status_key)
                formatted_name = status_key.replace("_", " ").title()
                color = self.CUSTOM_PALETTE[palette_idx % len(self.CUSTOM_PALETTE)]
                palette_idx += 1
                slices.append(
                    StatusDistributionItem(
                        name=formatted_name,
                        value=count,
                        color=color,
                    )
                )

        return slices

    async def _calculate_tasks_by_assignee(
        self,
        db: AsyncSession,
        *,
        project_id: Optional[UUID] = None,
        allowed_project_ids: Optional[List[UUID]] = None,
    ) -> List[AssigneeDistributionItem]:
        """Aggregate workload counts per assignee."""
        workload_rows = await task_dao.get_workload_by_assignee(
            db,
            project_id=project_id,
            allowed_project_ids=allowed_project_ids,
            include_deleted=False,
        )

        from collections import Counter

        name_counts = Counter(
            (row.get("assignee_name") or "Unassigned").strip()
            for row in workload_rows
        )
        seen_names: Dict[str, int] = {}

        items = []
        for row in workload_rows:
            full_name = (row.get("assignee_name") or "Unassigned").strip()
            email = row.get("assignee_email")
            assignee_id = row.get("assignee_id")
            count = row["count"]

            if name_counts[full_name] > 1:
                seen_names[full_name] = seen_names.get(full_name, 0) + 1
                if email:
                    email_prefix = email.split("@")[0][:8]
                    display_name = f"{full_name} ({email_prefix})"
                else:
                    display_name = f"{full_name} ({seen_names[full_name]})"
            else:
                display_name = full_name

            items.append(
                AssigneeDistributionItem(
                    assignee_id=str(assignee_id) if assignee_id else None,
                    assignee=full_name,
                    email=email,
                    name=display_name,
                    count=count,
                    tasks_count=count,
                )
            )
        return items

    async def _calculate_completion_trends(
        self,
        db: AsyncSession,
        *,
        project_id: Optional[UUID] = None,
        allowed_project_ids: Optional[List[UUID]] = None,
    ) -> List[CompletionTrendItem]:
        """
        Calculate task completions over the last 7 calendar days in chronological order.
        Uses project_activities status-transitions to 'done' as authoritative completion logs.
        Fills zero-completion days to ensure a continuous 7-day timeline.
        """
        now = datetime.now(timezone.utc)
        today = now.date()
        start_date = today - timedelta(days=6)  # 7-day window including today: [D-6, ..., D]

        # Query transition events where to_status == 'done'
        start_dt = datetime.combine(start_date, datetime.min.time(), tzinfo=timezone.utc)
        end_dt = datetime.combine(today, datetime.max.time(), tzinfo=timezone.utc)

        activity_records = await activity_dao.get_completions_over_interval(
            db,
            start_datetime=start_dt,
            end_datetime=end_dt,
            project_id=project_id,
            allowed_project_ids=allowed_project_ids,
        )

        # Count completion transitions by calendar date
        daily_counts = { (start_date + timedelta(days=i)): 0 for i in range(7) }

        for act in activity_records:
            if act.created_at:
                act_date = act.created_at.date()
                if act_date in daily_counts:
                    daily_counts[act_date] += 1

        # Also cross-check tasks currently in status == 'done' with updated_at in the window
        # to capture seeded or directly updated tasks if no activity transition log exists
        if not activity_records:
            completed_tasks = await task_dao.get_filtered(
                db,
                project_id=project_id,
                status="done",
                include_deleted=False,
            )
            for t in completed_tasks:
                if t.updated_at:
                    t_date = t.updated_at.date()
                    if t_date in daily_counts:
                        daily_counts[t_date] += 1

        # Build chronological 7-day series
        series = []
        for i in range(7):
            d = start_date + timedelta(days=i)
            iso_date_str = d.isoformat()
            count = daily_counts.get(d, 0)
            series.append(
                CompletionTrendItem(
                    date=iso_date_str,
                    completed=count,
                    completed_count=count,
                )
            )

        return series


# Shared singleton instance
analytics_service = AnalyticsService()
