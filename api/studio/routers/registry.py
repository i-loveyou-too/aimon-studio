from __future__ import annotations

from fastapi import APIRouter

from ..modules.registry import registry

router = APIRouter(tags=["registry"])


@router.get("/registry")
def get_registry():
    """Every module's manifest: tools (with JSON Schemas), blocks (with props schemas), events, settings."""
    return {"modules": [m.manifest() for m in registry.modules.values()]}
