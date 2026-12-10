from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    env: str
    session_days: int = 14

    @property
    def is_prod(self) -> bool:
        return self.env in {"prod", "production"}


def load_settings() -> Settings:
    return Settings(
        database_url=os.getenv("STUDIO_DATABASE_URL", "postgresql+psycopg://studio:studio@localhost:5432/studio"),
        env=os.getenv("STUDIO_ENV", "development").strip().lower(),
    )


settings = load_settings()
