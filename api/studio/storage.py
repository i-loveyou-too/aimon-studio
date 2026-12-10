"""File storage behind a small interface: local disk now, S3-compatible later (same `put/get/delete`).

Keys are `<workspace_id>/<sha256>` — content-addressed inside a workspace, never shared across workspaces.
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Optional, Protocol
from uuid import UUID

from sqlalchemy.orm import Session

from .models import StoredFile

MAX_BYTES = 30 * 1024 * 1024
ALLOWED = {"application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"}


class Storage(Protocol):
    def put(self, key: str, data: bytes) -> None: ...
    def get(self, key: str) -> bytes: ...


class LocalStorage:
    def __init__(self, root: str):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def _p(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if self.root.resolve() not in p.parents:
            raise ValueError("bad key")
        return p

    def put(self, key: str, data: bytes) -> None:
        p = self._p(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        if not p.exists():
            tmp = p.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(p)

    def get(self, key: str) -> bytes:
        return self._p(key).read_bytes()


_storage: Optional[Storage] = None


def storage() -> Storage:
    global _storage
    if _storage is None:
        _storage = LocalStorage(os.getenv("STUDIO_FILES_DIR", str(Path(__file__).resolve().parents[1] / ".files")))
    return _storage


def sniff(data: bytes, declared: str) -> str:
    if data[:4] == b"%PDF":
        return "application/pdf"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    return declared or "application/octet-stream"


def save(db: Session, workspace_id: UUID, name: str, data: bytes, mime: str, created_by: Optional[UUID],
         audience: str = "staff") -> StoredFile:
    if len(data) > MAX_BYTES:
        raise ValueError("파일이 너무 커요 (30MB까지).")
    real = sniff(data, mime)
    if real not in ALLOWED:
        raise ValueError("PDF와 이미지(PNG·JPG·WEBP·GIF)만 올릴 수 있어요.")
    h = hashlib.sha256(data).hexdigest()
    key = f"{workspace_id}/{h}"
    storage().put(key, data)
    f = StoredFile(workspace_id=workspace_id, name=name[:200] or "file", mime=real, size=len(data), sha256=h, key=key,
                   audience=audience, created_by=created_by)
    db.add(f)
    db.flush()
    return f


def file_out(f: StoredFile) -> dict:
    return {"id": str(f.id), "name": f.name, "mime": f.mime, "size": f.size, "audience": f.audience}
