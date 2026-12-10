"""Schedule runner: `python -m studio.flow.scheduler` checks every 20 s and starts schedule flows once per minute slot.
Safe to run more than one: the (workspace, flow, minute) slot is unique in flow_runs."""

from __future__ import annotations

import logging
import time

from ..db import SessionLocal
from .engine import tick


def main() -> None:  # pragma: no cover - loop
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    log = logging.getLogger("studio.flow.scheduler")
    while True:
        with SessionLocal() as db:
            for r in tick(db):
                log.info("started %s (%s) → %s", r.flow_name, r.flow_id, r.status)
        time.sleep(20)


if __name__ == "__main__":
    main()
