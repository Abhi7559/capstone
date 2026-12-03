"""add start_date to tasks

Revision ID: d4a9b1e2f3c4
Revises: 6cd9f727fc84
Create Date: 2026-12-01 15:55:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd4a9b1e2f3c4'
down_revision: Union[str, Sequence[str], None] = '6cd9f727fc84'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('tasks', sa.Column('start_date', sa.Date(), nullable=True))
    op.create_index(op.f('ix_tasks_start_date'), 'tasks', ['start_date'], unique=False)
    op.execute(
        "UPDATE tasks SET start_date = LEAST(DATE(created_at), due_date) "
        "WHERE start_date IS NULL AND due_date IS NOT NULL"
    )
    op.execute(
        "UPDATE tasks SET start_date = DATE(created_at) "
        "WHERE start_date IS NULL"
    )


def downgrade() -> None:
    op.drop_index(op.f('ix_tasks_start_date'), table_name='tasks')
    op.drop_column('tasks', 'start_date')
