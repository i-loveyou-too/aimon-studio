from __future__ import annotations

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import modules  # noqa: F401  (registers modules)
from .routers import agent, auth, files, public, registry, tools, workspaces


@asynccontextmanager
async def lifespan(app: FastAPI):
    stop = None
    if os.getenv("STUDIO_SCHEDULER", "").strip() in ("1", "true", "on"):
        from .flow.scheduler import start_background

        stop = start_background(float(os.getenv("STUDIO_SCHEDULER_EVERY", "20")))
    yield
    if stop:
        stop.set()


def create_app() -> FastAPI:
    app = FastAPI(title="AIMON STUDIO API", version="0.1.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000"], allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])
    for r in (agent.router, auth.router, files.router, workspaces.router, tools.router, registry.router, public.router):
        app.include_router(r)

    from .aimon import mount as mount_aimon

    mount_aimon(app)  # the existing AIMON 2.x screens' API (/v2/...), on STUDIO records

    @app.get("/health")
    def health():
        return {"ok": True}

    return app


app = create_app()
