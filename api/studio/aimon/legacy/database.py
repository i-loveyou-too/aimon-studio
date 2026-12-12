"""Replaces the AIMON 2.x `database` module: Base is the records-backed model base, get_db the compat session."""

from ..orm import Base  # noqa: F401
from ..deps import get_db  # noqa: F401
