from __future__ import annotations

from alembic import context
from sqlalchemy import create_engine

from studio import modules  # noqa: F401
from studio.config import load_settings
from studio.db import Base
from studio import models  # noqa: F401

target_metadata = Base.metadata


def run() -> None:
    url = context.config.attributes.get("url") or load_settings().database_url
    engine = create_engine(url)
    with engine.connect() as conn:
        context.configure(connection=conn, target_metadata=target_metadata)
        with context.begin_transaction():
            context.run_migrations()


run()
