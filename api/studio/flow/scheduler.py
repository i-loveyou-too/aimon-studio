"""Schedule runner: `python -m studio.flow.scheduler` checks every 20 s and starts schedule flows once per minute slot.
Or inside the API: STUDIO_SCHEDULER=1 starts the same check in a background thread on startup.
Safe to run more than one: the (workspace, flow, minute) slot is unique in flow_runs."""

from __future__ import annotations

import logging
import threading
import time

from ..db import SessionLocal
from .engine import tick


log = logging.getLogger("studio.flow.scheduler")


def run_once() -> int:
    """One check. Errors are logged, never raised, so the loop (and the API process it may live in) keeps going."""
    try:
        with SessionLocal() as db:
            started = tick(db)
            for r in started:
                log.info("started %s (%s) → %s", r.flow_name, r.flow_id, r.status)
            return len(started)
    except Exception:  # pragma: no cover - logged
        log.exception("schedule check failed")
        return 0


def start_background(every: float = 20.0) -> threading.Event:
    """Run the schedule check inside the API process (STUDIO_SCHEDULER=1). Returns an Event that stops it."""
    stop = threading.Event()

    def loop() -> None:
        while not stop.wait(every):
            run_once()

    threading.Thread(target=loop, name="studio-scheduler", daemon=True).start()
    log.info("in-process scheduler on (every %ss)", every)
    return stop


def main() -> None:  # pragma: no cover - loop
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    while True:
        run_once()
        time.sleep(20)


if __name__ == "__main__":
    main()
