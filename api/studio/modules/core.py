"""`core` module — the platform itself as tools: workspace, members, modules, projects and the spec.

Everything the Studio UI does (and everything the agent may do) to a system goes through these tools.
"""

from __future__ import annotations
from ..josa import eul, iga, euro, repr_q

from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import func, select

from ..models import Account, Membership, ModuleInstall, Project, SpecVersion, Workspace, now_utc
from ..spec.patch import PatchError, apply_patch
from ..spec.schema import empty_spec
from ..spec.validate import SpecInvalid, validate_spec
from . import records
from .registry import ALL, STAFF, STAFF_ASSIST, Module, ToolContext, ToolError, ToolResult, registry, tool

# ---------------------------------------------------------------- inputs


class Empty(BaseModel):
    pass


class RenameIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class MemberAddIn(BaseModel):
    email: str
    role: Literal["teacher", "assistant", "student", "parent"]


class MemberRemoveIn(BaseModel):
    account_id: UUID


class MemberRestoreIn(BaseModel):
    account_id: UUID
    role: str


class ModuleIn(BaseModel):
    module_id: str


class ModuleInstallIn(BaseModel):
    module_id: str
    settings: Dict[str, Any] = {}


class ModuleConfigureIn(BaseModel):
    module_id: str
    settings: Dict[str, Any]


class ProjectCreateIn(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")
    name: str = Field(min_length=1, max_length=80)
    spec: Optional[Dict[str, Any]] = None  # start from a template spec


class ProjectIn(BaseModel):
    project_id: UUID


class SpecPatchIn(BaseModel):
    project_id: UUID
    base_rev: int
    ops: List[Dict[str, Any]] = Field(min_length=1, max_length=200)
    message: str = Field(default="", max_length=300)


class SpecRestoreIn(BaseModel):
    project_id: UUID
    rev: int
    message: str = Field(default="", max_length=300)


class SpecValidateIn(BaseModel):
    spec: Dict[str, Any]


class SpecPublishIn(BaseModel):
    project_id: UUID
    rev: Optional[int] = None  # None = current


class SpecGetIn(BaseModel):
    project_id: UUID
    rev: Optional[int] = None


class RecordRestoreIn(BaseModel):
    record_id: UUID
    version: int


# ---------------------------------------------------------------- helpers


def _ws(ctx: ToolContext) -> Workspace:
    return ctx.db.get(Workspace, ctx.workspace_id)


def _project(ctx: ToolContext, pid: UUID) -> Project:
    p = ctx.db.get(Project, pid)
    if p is None or p.workspace_id != ctx.workspace_id:
        raise ToolError("프로젝트를 찾을 수 없어요.", code="not_found", status=404)
    return p


def _version(ctx: ToolContext, p: Project, rev: int) -> SpecVersion:
    v = ctx.db.execute(select(SpecVersion).where(SpecVersion.project_id == p.id, SpecVersion.rev == rev)).scalar_one_or_none()
    if v is None:
        raise ToolError(f"{rev}번 버전이 없어요.", code="not_found", status=404)
    return v


def installed_modules(ctx: ToolContext) -> Dict[str, ModuleInstall]:
    rows = ctx.db.execute(select(ModuleInstall).where(ModuleInstall.workspace_id == ctx.workspace_id)).scalars()
    return {r.module_id: r for r in rows if r.enabled}


def _validate(ctx: ToolContext, spec: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return validate_spec(spec, set(installed_modules(ctx)) | set(registry.core_ids()))
    except SpecInvalid as e:
        raise ToolError("명세 검증 실패: " + "; ".join(e.problems[:10]), code="spec_invalid", status=422)


def _new_version(ctx: ToolContext, p: Project, spec: Dict[str, Any], ops: List[Any], message: str) -> SpecVersion:
    p.current_rev += 1
    v = SpecVersion(workspace_id=p.workspace_id, project_id=p.id, rev=p.current_rev, spec=spec, ops=ops,
                    message=message, author_id=ctx.actor_id, via=ctx.via)
    ctx.db.add(v)
    ctx.db.flush()
    return v


def project_out(p: Project) -> Dict[str, Any]:
    return {"id": str(p.id), "slug": p.slug, "name": p.name, "current_rev": p.current_rev,
            "published_rev": p.published_rev, "archived": p.archived_at is not None}


# ---------------------------------------------------------------- workspace & members


@tool("core.workspace_get", "워크스페이스 정보", "Workspace name, kind and the caller's role.", Empty, "read", ALL)
def workspace_get(ctx: ToolContext, _: Empty) -> ToolResult:
    w = _ws(ctx)
    return ToolResult({"id": str(w.id), "slug": w.slug, "name": w.name, "kind": w.kind, "role": ctx.role})


@tool("core.workspace_rename", "워크스페이스 이름 바꾸기", "Rename the workspace.", RenameIn, "reversible", frozenset({"owner"}),
      verify=lambda ctx, d, r: None if _ws(ctx).name == d.name else "이름이 바뀌지 않았어요")
def workspace_rename(ctx: ToolContext, d: RenameIn) -> ToolResult:
    w = _ws(ctx)
    before = w.name
    w.name = d.name
    return ToolResult({"name": w.name}, f"이름을 '{before}' → '{d.name}'(으)로 바꿔요.",
                      {"tool": "core.workspace_rename", "input": {"name": before}})


@tool("core.member_list", "구성원 목록", "Members of this workspace with their roles.", Empty, "read", STAFF_ASSIST)
def member_list(ctx: ToolContext, _: Empty) -> ToolResult:
    rows = ctx.db.execute(
        select(Membership, Account).join(Account, Account.id == Membership.account_id)
        .where(Membership.workspace_id == ctx.workspace_id).order_by(Account.name)
    ).all()
    return ToolResult({"members": [{"account_id": str(a.id), "name": a.name, "email": a.email, "role": m.role} for m, a in rows]})


@tool("core.member_add", "구성원 추가", "Add an existing account to this workspace with a role.", MemberAddIn, "reversible", STAFF,
      flow=False)
def member_add(ctx: ToolContext, d: MemberAddIn) -> ToolResult:
    acc = ctx.db.execute(select(Account).where(Account.email == d.email.strip().lower())).scalar_one_or_none()
    if acc is None:
        raise ToolError("그 이메일로 가입한 계정이 없어요.", code="not_found", status=404)
    if ctx.role != "owner" and d.role == "teacher":
        raise ToolError("강사 추가는 소유자만 할 수 있어요.", code="forbidden", status=403)
    exists = ctx.db.execute(select(Membership).where(Membership.workspace_id == ctx.workspace_id,
                                                     Membership.account_id == acc.id)).scalar_one_or_none()
    if exists:
        raise ToolError("이미 구성원이에요.", code="exists", status=409)
    ctx.db.add(Membership(workspace_id=ctx.workspace_id, account_id=acc.id, role=d.role))
    return ToolResult({"account_id": str(acc.id), "role": d.role}, f"{acc.name}님을 {d.role}(으)로 추가해요.",
                      {"tool": "core.member_remove", "input": {"account_id": str(acc.id)}})


@tool("core.member_remove", "구성원 내보내기", "Remove a member (not the owner).", MemberRemoveIn, "reversible", STAFF, flow=False)
def member_remove(ctx: ToolContext, d: MemberRemoveIn) -> ToolResult:
    m = ctx.db.execute(select(Membership).where(Membership.workspace_id == ctx.workspace_id,
                                                Membership.account_id == d.account_id)).scalar_one_or_none()
    if m is None:
        raise ToolError("구성원이 아니에요.", code="not_found", status=404)
    if m.role == "owner":
        raise ToolError("소유자는 내보낼 수 없어요.", code="forbidden", status=403)
    if m.role == "teacher" and ctx.role != "owner":
        raise ToolError("강사는 소유자만 내보낼 수 있어요.", code="forbidden", status=403)
    role = m.role
    ctx.db.delete(m)
    return ToolResult({"account_id": str(d.account_id)}, "구성원을 내보내요.",
                      {"tool": "core.member_restore", "input": {"account_id": str(d.account_id), "role": role}})


@tool("core.member_restore", "구성원 복구", "Undo of member_remove.", MemberRestoreIn, "reversible", STAFF, flow=False)
def member_restore(ctx: ToolContext, d: MemberRestoreIn) -> ToolResult:
    ctx.db.add(Membership(workspace_id=ctx.workspace_id, account_id=d.account_id, role=d.role))
    return ToolResult({"account_id": str(d.account_id), "role": d.role}, "구성원을 되돌려요.",
                      {"tool": "core.member_remove", "input": {"account_id": str(d.account_id)}})


# ---------------------------------------------------------------- modules


@tool("core.module_catalog", "모듈 목록", "Every module in the registry and whether it is installed here.", Empty, "read", ALL)
def module_catalog(ctx: ToolContext, _: Empty) -> ToolResult:
    inst = installed_modules(ctx)
    return ToolResult({"modules": [
        {"id": m.id, "title": m.title, "description": m.description, "version": m.version, "core": m.core,
         "depends_on": m.depends_on, "installed": m.core or m.id in inst,
         "settings": (inst[m.id].settings if m.id in inst else {}),
         "blocks": [b.name for b in m.blocks], "tools": [t.name for t in m.tools]}
        for m in registry.modules.values()
    ]})


def _module(mid: str):
    m = registry.modules.get(mid)
    if m is None:
        raise ToolError(f"없는 모듈이에요: {mid}", code="not_found", status=404)
    return m


def _settings(mid: str, raw: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return _module(mid).settings.model_validate(raw).model_dump(mode="json")
    except Exception as e:  # pydantic ValidationError
        raise ToolError(f"{mid} 설정이 올바르지 않아요: {e}", code="bad_settings", status=422)


@tool("core.module_install", "모듈 켜기", "Install (enable) a module in this workspace.", ModuleInstallIn, "reversible", STAFF,
      verify=lambda ctx, d, r: None if d.module_id in installed_modules(ctx) or _module(d.module_id).core else "설치되지 않았어요")
def module_install(ctx: ToolContext, d: ModuleInstallIn) -> ToolResult:
    m = _module(d.module_id)
    if m.core:
        return ToolResult({"module_id": m.id, "installed": True}, f"{m.title}은(는) 기본 모듈이라 항상 켜져 있어요.")
    inst = installed_modules(ctx)
    missing = [x for x in m.depends_on if x not in inst and not _module(x).core]
    if missing:
        raise ToolError(f"{eul(m.title)} 쓰려면 먼저 {', '.join(missing)} 모듈을 켜야 해요.", code="missing_dependency")
    settings = _settings(m.id, d.settings)
    row = ctx.db.execute(select(ModuleInstall).where(ModuleInstall.workspace_id == ctx.workspace_id,
                                                     ModuleInstall.module_id == m.id)).scalar_one_or_none()
    if row is None:
        ctx.db.add(ModuleInstall(workspace_id=ctx.workspace_id, module_id=m.id, version=m.version, settings=settings))
    else:
        if row.enabled:
            raise ToolError("이미 켜져 있어요.", code="exists", status=409)
        row.enabled, row.settings, row.version = True, settings, m.version
    return ToolResult({"module_id": m.id, "settings": settings}, f"{m.title} 모듈을 켜요.",
                      {"tool": "core.module_uninstall", "input": {"module_id": m.id}})


@tool("core.module_uninstall", "모듈 끄기", "Disable a module. Its data is kept.", ModuleIn, "reversible", STAFF)
def module_uninstall(ctx: ToolContext, d: ModuleIn) -> ToolResult:
    m = _module(d.module_id)
    if m.core:
        raise ToolError("기본 모듈은 끌 수 없어요.", code="forbidden", status=403)
    inst = installed_modules(ctx)
    row = inst.get(m.id)
    if row is None:
        raise ToolError("켜져 있지 않아요.", code="not_found", status=404)
    users = [x.title for x in registry.modules.values() if m.id in x.depends_on and x.id in inst]
    if users:
        raise ToolError(f"{iga(', '.join(users))} 이 모듈을 쓰고 있어요.", code="in_use")
    row.enabled = False
    return ToolResult({"module_id": m.id}, f"{m.title} 모듈을 꺼요. 데이터는 남아 있어요.",
                      {"tool": "core.module_install", "input": {"module_id": m.id, "settings": row.settings}})


@tool("core.module_configure", "모듈 설정", "Change a module's settings.", ModuleConfigureIn, "reversible", STAFF)
def module_configure(ctx: ToolContext, d: ModuleConfigureIn) -> ToolResult:
    row = installed_modules(ctx).get(d.module_id)
    if row is None:
        raise ToolError("켜져 있지 않은 모듈이에요.", code="not_found", status=404)
    before = dict(row.settings)
    row.settings = _settings(d.module_id, d.settings)
    return ToolResult({"module_id": d.module_id, "settings": row.settings}, f"{d.module_id} 설정을 바꿔요.",
                      {"tool": "core.module_configure", "input": {"module_id": d.module_id, "settings": before}})


# ---------------------------------------------------------------- projects & spec


@tool("core.project_list", "프로젝트 목록", "Projects (systems) in this workspace.", Empty, "read", ALL)
def project_list(ctx: ToolContext, _: Empty) -> ToolResult:
    rows = ctx.db.execute(select(Project).where(Project.workspace_id == ctx.workspace_id).order_by(Project.created_at)).scalars()
    return ToolResult({"projects": [project_out(p) for p in rows]})


@tool("core.project_create", "프로젝트 만들기", "Create a project with an empty (or template) spec as rev 1.", ProjectCreateIn,
      "reversible", STAFF)
def project_create(ctx: ToolContext, d: ProjectCreateIn) -> ToolResult:
    exists = ctx.db.execute(select(func.count()).select_from(Project).where(Project.workspace_id == ctx.workspace_id,
                                                                           Project.slug == d.slug)).scalar()
    if exists:
        raise ToolError("같은 주소의 프로젝트가 있어요.", code="exists", status=409)
    spec = _validate(ctx, d.spec if d.spec is not None else empty_spec(d.name))
    p = Project(workspace_id=ctx.workspace_id, slug=d.slug, name=d.name, created_by=ctx.actor_id, current_rev=0)
    ctx.db.add(p)
    ctx.db.flush()
    _new_version(ctx, p, spec, [], "프로젝트 생성")
    return ToolResult(project_out(p), f"'{d.name}' 프로젝트를 만들어요.",
                      {"tool": "core.project_archive", "input": {"project_id": str(p.id)}})


@tool("core.project_archive", "프로젝트 보관", "Archive a project (hidden, unpublished, kept).", ProjectIn, "reversible", STAFF)
def project_archive(ctx: ToolContext, d: ProjectIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    if p.archived_at is not None:
        raise ToolError("이미 보관된 프로젝트예요.", code="exists", status=409)
    p.archived_at = now_utc()
    return ToolResult(project_out(p), f"'{p.name}'을(를) 보관해요.",
                      {"tool": "core.project_unarchive", "input": {"project_id": str(p.id)}})


@tool("core.project_unarchive", "프로젝트 꺼내기", "Bring an archived project back.", ProjectIn, "reversible", STAFF)
def project_unarchive(ctx: ToolContext, d: ProjectIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    p.archived_at = None
    return ToolResult(project_out(p), f"'{p.name}'을(를) 다시 꺼내요.",
                      {"tool": "core.project_archive", "input": {"project_id": str(p.id)}})


@tool("core.spec_get", "명세 보기", "The project's spec at a revision (default current).", SpecGetIn, "read", STAFF_ASSIST)
def spec_get(ctx: ToolContext, d: SpecGetIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    v = _version(ctx, p, d.rev or p.current_rev)
    return ToolResult({"project": project_out(p), "rev": v.rev, "spec": v.spec})


@tool("core.spec_view", "내 화면", "Pages the caller may see: staff get the current rev (all pages); students/parents "
      "get the published rev, only their own audience + public pages, never flows.", ProjectIn, "read", ALL)
def spec_view(ctx: ToolContext, d: ProjectIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    staff = ctx.role in ("owner", "teacher", "assistant")
    rev = p.current_rev if staff else p.published_rev
    if rev is None or (p.archived_at is not None and not staff):
        raise ToolError("아직 게시되지 않았어요.", code="not_published", status=404)
    spec = dict(_version(ctx, p, rev).spec)
    if not staff:
        spec["pages"] = [pg for pg in spec["pages"] if pg["audience"] in (ctx.role, "public")]
        spec["flows"] = []
    return ToolResult({"project": project_out(p), "rev": rev, "spec": spec, "role": ctx.role})


@tool("core.spec_history", "변경 이력", "Every revision with who/what/why.", ProjectIn, "read", STAFF_ASSIST)
def spec_history(ctx: ToolContext, d: ProjectIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    rows = ctx.db.execute(
        select(SpecVersion, Account.name).outerjoin(Account, Account.id == SpecVersion.author_id)
        .where(SpecVersion.project_id == p.id).order_by(SpecVersion.rev.desc())
    ).all()
    return ToolResult({"published_rev": p.published_rev, "history": [
        {"rev": v.rev, "message": v.message, "via": v.via, "author": name, "ops": len(v.ops or []),
         "at": v.created_at.isoformat()} for v, name in rows]})


@tool("core.spec_validate", "명세 검사", "Check a spec without saving it.", SpecValidateIn, "read", STAFF_ASSIST)
def spec_validate(ctx: ToolContext, d: SpecValidateIn) -> ToolResult:
    try:
        validate_spec(d.spec, set(installed_modules(ctx)) | set(registry.core_ids()))
        return ToolResult({"ok": True, "problems": []})
    except SpecInvalid as e:
        return ToolResult({"ok": False, "problems": e.problems})


def _verify_patch(ctx: ToolContext, d: SpecPatchIn, r: ToolResult) -> Optional[str]:
    p = _project(ctx, d.project_id)
    v = _version(ctx, p, p.current_rev)
    return None if v.rev == r.output["rev"] and v.spec == r.output["spec"] else "저장된 명세가 결과와 달라요"


@tool("core.spec_patch", "명세 고치기",
      "Apply an RFC 6902 JSON Patch to the project spec. base_rev must be the current rev (else conflict). "
      "The result is validated against the schema and the module registry, then saved as a new revision.",
      SpecPatchIn, "reversible", STAFF, verify=_verify_patch)
def spec_patch(ctx: ToolContext, d: SpecPatchIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    if d.base_rev != p.current_rev:
        raise ToolError(f"그사이 명세가 바뀌었어요 (기준 {d.base_rev}, 현재 {p.current_rev}). 다시 불러와 주세요.",
                        code="conflict", status=409)
    cur = _version(ctx, p, p.current_rev)
    try:
        nxt = apply_patch(cur.spec, d.ops)
    except (PatchError, KeyError) as e:
        raise ToolError(f"패치를 적용할 수 없어요: {e}", code="bad_patch", status=422)
    nxt = _validate(ctx, nxt)
    if nxt == cur.spec:
        raise ToolError("바뀌는 내용이 없어요.", code="no_change")
    v = _new_version(ctx, p, nxt, d.ops, d.message or f"{len(d.ops)}곳 수정")
    return ToolResult({"rev": v.rev, "spec": v.spec}, d.message or f"명세 {len(d.ops)}곳을 고쳐요.",
                      {"tool": "core.spec_restore", "input": {"project_id": str(p.id), "rev": cur.rev,
                                                              "message": f"{v.rev}번 변경 되돌리기"}})


@tool("core.spec_restore", "버전 되돌리기", "Make an earlier revision current again (as a new revision; nothing is lost).",
      SpecRestoreIn, "reversible", STAFF)
def spec_restore(ctx: ToolContext, d: SpecRestoreIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    old = _version(ctx, p, d.rev)
    before = p.current_rev
    spec = _validate(ctx, old.spec)
    v = _new_version(ctx, p, spec, [{"op": "replace", "path": "", "value": "<rev %d>" % d.rev}], d.message or f"{d.rev}번 버전으로 되돌림")
    return ToolResult({"rev": v.rev, "spec": v.spec}, f"{d.rev}번 버전으로 되돌려요.",
                      {"tool": "core.spec_restore", "input": {"project_id": str(p.id), "rev": before}})


@tool("core.spec_publish", "게시", "Publish a revision: the channel's public pages switch to it.", SpecPublishIn,
      "irreversible", STAFF, flow=False)
def spec_publish(ctx: ToolContext, d: SpecPublishIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    if p.archived_at is not None:
        raise ToolError("보관된 프로젝트는 게시할 수 없어요.", code="archived")
    rev = d.rev or p.current_rev
    _version(ctx, p, rev)
    before = p.published_rev
    p.published_rev = rev
    undo = {"tool": "core.spec_publish", "input": {"project_id": str(p.id), "rev": before}} if before else \
        {"tool": "core.spec_unpublish", "input": {"project_id": str(p.id)}}
    return ToolResult(project_out(p), f"{rev}번 버전을 게시해요.", undo)


@tool("core.spec_unpublish", "게시 내리기", "Take the project offline.", ProjectIn, "irreversible", STAFF, flow=False)
def spec_unpublish(ctx: ToolContext, d: ProjectIn) -> ToolResult:
    p = _project(ctx, d.project_id)
    before = p.published_rev
    p.published_rev = None
    undo = {"tool": "core.spec_publish", "input": {"project_id": str(p.id), "rev": before}} if before else None
    return ToolResult(project_out(p), "게시를 내려요.", undo)


@tool("core.record_restore", "항목 되돌리기", "Restore a module record to an earlier version (undo for module tools).",
      RecordRestoreIn, "reversible", STAFF_ASSIST | {"student"})
def record_restore(ctx: ToolContext, d: RecordRestoreIn) -> ToolResult:
    from ..models import Record

    r0 = ctx.db.get(Record, d.record_id)
    if r0 is None or r0.workspace_id != ctx.workspace_id:
        raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
    if ctx.role == "student":
        from .kit import my_student_ids

        if r0.created_by != ctx.actor_id and (r0.subject_id is None or r0.subject_id not in my_student_ids(ctx)):
            raise ToolError("본인 항목만 되돌릴 수 있어요.", code="forbidden", status=403)
    before = r0.version
    r = records.restore(ctx, d.record_id, d.version)
    return ToolResult(records.out(r), f"{d.version}번째 상태로 되돌려요.",
                      {"tool": "core.record_restore", "input": {"record_id": str(r.id), "version": before}})


class RecordRestoreManyIn(BaseModel):
    items: List[RecordRestoreIn] = Field(min_length=1, max_length=500)


@tool("core.record_restore_many", "여러 항목 되돌리기", "Restore several records at once (undo for bulk module tools).",
      RecordRestoreManyIn, "reversible", STAFF_ASSIST, flow=False)
def record_restore_many(ctx: ToolContext, d: RecordRestoreManyIn) -> ToolResult:
    from ..models import Record

    befores = []
    for it in d.items:
        r0 = ctx.db.get(Record, it.record_id)
        if r0 is None or r0.workspace_id != ctx.workspace_id:
            raise ToolError("항목을 찾을 수 없어요.", code="not_found", status=404)
        befores.append({"record_id": str(r0.id), "version": r0.version})
        records.restore(ctx, it.record_id, it.version)
    return ToolResult({"count": len(d.items)}, f"항목 {len(d.items)}개를 되돌려요.",
                      {"tool": "core.record_restore_many", "input": {"items": befores}})


core = registry.register(Module(
    id="core", version="1.0.0", title="기본", description="워크스페이스·구성원·모듈·프로젝트·명세", core=True,
    tools=[workspace_get, workspace_rename, member_list, member_add, member_remove, member_restore,
           module_catalog, module_install, module_uninstall, module_configure,
           project_list, project_create, project_archive, project_unarchive,
           spec_get, spec_view, spec_history, spec_validate, spec_patch, spec_restore, spec_publish, spec_unpublish,
           record_restore, record_restore_many],
))
