"""Addresses a person has confirmed for a customer, besides the main one."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '0002'
down_revision = '0001'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('customers', sa.Column('known_emails', postgresql.JSONB(), server_default='[]', nullable=False))


def downgrade():
    op.drop_column('customers', 'known_emails')
