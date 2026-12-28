"""the next email, when a person has written it"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("invoices", sa.Column("draft", postgresql.JSONB(none_as_null=True), nullable=True))


def downgrade():
    op.drop_column("invoices", "draft")
