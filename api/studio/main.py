from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import modules  # noqa: F401  (registers modules)
from .routers import agent, auth, files, public, registry, tools, workspaces


def create_app() -> FastAPI:
    app = FastAPI(title="AIMON STUDIO API", version="0.1.0")
    app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:3000"], allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])
    for r in (agent.router, auth.router, files.router, workspaces.router, tools.router, registry.router, public.router):
        app.include_router(r)

    @app.get("/health")
    def health():
        return {"ok": True}

    return app


app = create_app()
