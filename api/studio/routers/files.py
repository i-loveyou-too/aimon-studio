from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response

from ..auth import workspace_ctx
from ..models import StoredFile
from ..modules.registry import ToolContext
from ..storage import file_out, save, storage

router = APIRouter(prefix="/w/{slug}/files", tags=["files"])
STAFF = {"owner", "teacher", "assistant"}


@router.post("")
async def upload(file: UploadFile = File(...), audience: str = Form("staff"), ctx: ToolContext = Depends(workspace_ctx)):
    if ctx.role not in STAFF | {"student"}:
        raise HTTPException(403, "파일을 올릴 권한이 없어요.")
    if audience not in ("staff", "members") or (ctx.role == "student" and audience != "staff"):
        audience = "staff"
    data = await file.read()
    try:
        f = save(ctx.db, ctx.workspace_id, file.filename or "file", data, file.content_type or "", ctx.actor_id, audience)
    except ValueError as e:
        raise HTTPException(422, str(e))
    ctx.db.commit()
    return file_out(f)


def can_read(ctx: ToolContext, f: StoredFile) -> bool:
    if ctx.role in STAFF or f.audience == "members" or f.created_by == ctx.actor_id:
        return True
    if ctx.role == "student":
        from ..modules.classroom import student_can_read_class_file
        from ..modules.education import student_can_read_file

        return student_can_read_file(ctx, f.id) or student_can_read_class_file(ctx, str(f.id))
    return False


@router.get("/{file_id}")
def download(file_id: UUID, ctx: ToolContext = Depends(workspace_ctx)):
    f = ctx.db.get(StoredFile, file_id)
    if f is None or f.workspace_id != ctx.workspace_id or f.deleted_at is not None or not can_read(ctx, f):
        raise HTTPException(404, "파일이 없어요.")
    return Response(storage().get(f.key), media_type=f.mime,
                    headers={"Content-Disposition": f"inline; filename*=UTF-8''{__import__('urllib.parse').parse.quote(f.name)}",
                             "Cache-Control": "private, max-age=3600"})
