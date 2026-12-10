"""Database engine, sessions and the tenant context.

Every tenant table carries `workspace_id` and is protected by PostgreSQL row level security
(see migrations). The policy reads `app.workspace_id`, which we set with `set_config(..., true)`
(transaction-local) at the start of every transaction from `session.info["workspace_id"]`.

No workspace in the session -> the setting is empty -> tenant tables return no rows.
So forgetting to scope a query fails closed, not open.
"""

from __future__ import annotations

from contextlib import contextmanager
from typing import Iterator, Optional
from uuid import UUID

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


class Base(DeclarativeBase):
    pass


engine = create_engine(settings.database_url, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


@event.listens_for(Session, "after_begin")
def _apply_tenant(session: Session, transaction, connection) -> None:  # noqa: ANN001
    ws = session.info.get("workspace_id")
    acc = session.info.get("account_id")
    connection.execute(
        text("select set_config('app.workspace_id', :ws, true), set_config('app.account_id', :acc, true)"),
        {"ws": str(ws) if ws else "", "acc": str(acc) if acc else ""},
    )


def set_tenant(session: Session, workspace_id: Optional[UUID], account_id: Optional[UUID] = None) -> None:
    """Scope the session to one workspace. Applies to the current transaction immediately."""
    session.info["workspace_id"] = workspace_id
    if account_id is not None:
        session.info["account_id"] = account_id
    if session.in_transaction():
        session.execute(
            text("select set_config('app.workspace_id', :ws, true), set_config('app.account_id', :acc, true)"),
            {"ws": str(workspace_id) if workspace_id else "", "acc": str(session.info.get("account_id") or "")},
        )


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_scope(workspace_id: Optional[UUID] = None) -> Iterator[Session]:
    db = SessionLocal()
    db.info["workspace_id"] = workspace_id
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
