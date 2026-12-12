"""Importing this package registers every module, in dependency order."""

from . import core  # noqa: F401
from . import basic  # noqa: F401  students, calendar, checklist, memo, timer
from . import education  # noqa: F401  bank, paper, grade, solve, fix, report
from . import flow  # noqa: F401  automations (core)
from . import coach  # noqa: F401  PERSONAL AI: today, notes, suggestions
from . import platform  # noqa: F401  templates, usage (core)
from . import classroom  # noqa: F401  CLASS: lessons, 판서, 수업 자료실
from .. import aimon  # noqa: E402,F401  AIMON 2.x screens: module `aimon` (blocks, undo tool); routers mount in main
