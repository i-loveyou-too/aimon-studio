"""A small SQLAlchemy-shaped layer over STUDIO records, so the AIMON 2.x backend code runs on STUDIO unchanged.

The ported AIMON routers (studio/aimon/legacy/*) were written for SQLAlchemy tables. Here every legacy table is a
record kind in the `aimon` module (Student stays the STUDIO `students.student` record), and this module offers the
subset of the SQLAlchemy API that code uses: Column/relationship declarations, `db.query(...).filter(...)`,
`order_by`, `first/all/count`, `db.add/delete/get/flush/commit`. Every write goes through
`studio.modules.records`, so it is versioned (record_history), tenant-isolated (RLS) and undoable.

`id` of a legacy object is the record's short integer `n` (migration 0005). Dates and times are stored as ISO
strings inside record.data; LargeBinary columns go to the STUDIO file storage and only the key is stored.
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date, datetime, time, timezone
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple, Type

from sqlalchemy import select

from ..models import Record
from ..modules import records as R
from ..modules.registry import ToolContext

# ------------------------------------------------------------------ column types


class _Type:
    def __init__(self, *a, **kw):
        self.args = a

    def __call__(self, *a, **kw):  # String(100) after String
        return type(self)(*a, **kw)


class Integer(_Type): ...
class BigInteger(Integer): ...
class String(_Type): ...
class Text(String): ...
class Boolean(_Type): ...
class Date(_Type): ...
class DateTime(_Type): ...
class Time(_Type): ...
class Float(_Type): ...
class Numeric(Float): ...
class LargeBinary(_Type): ...
class JSON(_Type): ...


def _as_type(t):
    return t() if isinstance(t, type) else t


class ForeignKey:
    def __init__(self, target: str, **kw):
        self.table, _, self.col = target.partition(".")


class UniqueConstraint:
    def __init__(self, *cols, **kw):
        self.cols = cols


class Index(UniqueConstraint): ...


class Agg:
    """func.count/max/min/sum(col) in db.query(...).group_by(...)."""

    def __init__(self, fn: str, ref):
        self.fn, self.ref, self.name = fn, ref, fn

    def over(self, rows) -> Any:
        vals = [self.ref.val(r) for r in rows]
        if self.fn == "count":
            return len([v for v in vals if v is not None])
        vals = [v for v in vals if v is not None]
        if not vals:
            return None
        return {"max": max, "min": min, "sum": sum}[self.fn](vals)

    def label(self, name):
        self.name = name
        return self


class _Func:
    """func.now() as a column default; func.count/max/min/sum as aggregates in grouped queries."""

    def __getattr__(self, name):
        if name in ("count", "max", "min", "sum"):
            return lambda ref=None, *a, **kw: Agg(name, ref)
        return lambda *a, **kw: ("func", name, a)


func = _Func()


def _now():
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ expressions


class Pred:
    def __init__(self, fn: Callable[[Any], bool]):
        self.fn = fn

    def __call__(self, o) -> bool:
        return bool(self.fn(o))

    def __and__(self, other):
        return Pred(lambda o: self(o) and other(o))

    def __or__(self, other):
        return Pred(lambda o: self(o) or other(o))

    def __invert__(self):
        return Pred(lambda o: not self(o))


def or_(*ps):
    return Pred(lambda o: any(p(o) for p in ps))


def and_(*ps):
    return Pred(lambda o: all(p(o) for p in ps))


def not_(p):
    return ~p


class Order:
    def __init__(self, ref: "ColRef", desc: bool = False, nulls_last: bool = False):
        self.ref, self.desc, self.nulls_last = ref, desc, nulls_last

    def nullslast(self):
        return Order(self.ref, self.desc, True)

    nulls_last = nullslast


def _cmp_key(v):
    if v is None:
        return (0, 0)
    if isinstance(v, datetime):
        return (1, v if v.tzinfo else v.replace(tzinfo=timezone.utc))
    return (1, v)


class ColRef:
    """Model.column used in an expression: Assignment.status == "done"."""

    def __init__(self, model, name):
        self.model, self.name = model, name

    def val(self, o):
        if isinstance(o, tuple):  # a joined row (A, B): pick the object of this model
            for x in o:
                if isinstance(x, self.model):
                    return getattr(x, self.name)
            return None
        return getattr(o, self.name)

    def _coerce(self, v):
        c = self.model.__columns__.get(self.name)
        return c.load(c.dump(v)) if c is not None and v is not None and not isinstance(v, (ColRef,)) else v

    def _bin(self, other, op):
        if isinstance(other, ColRef):
            return Pred(lambda o: op(self.val(o), other.val(o)))
        other = self._coerce(other)
        return Pred(lambda o: op(self.val(o), other))

    def __eq__(self, other):  # type: ignore[override]
        return self._bin(other, lambda a, b: a == b)

    def __ne__(self, other):  # type: ignore[override]
        return self._bin(other, lambda a, b: a != b)

    def __lt__(self, other):
        return self._bin(other, lambda a, b: a is not None and b is not None and _cmp_key(a) < _cmp_key(b))

    def __le__(self, other):
        return self._bin(other, lambda a, b: a is not None and b is not None and _cmp_key(a) <= _cmp_key(b))

    def __gt__(self, other):
        return self._bin(other, lambda a, b: a is not None and b is not None and _cmp_key(a) > _cmp_key(b))

    def __ge__(self, other):
        return self._bin(other, lambda a, b: a is not None and b is not None and _cmp_key(a) >= _cmp_key(b))

    def __hash__(self):
        return hash((self.model, self.name))

    def in_(self, values):
        vals = [self._coerce(v) for v in values]
        return Pred(lambda o: self.val(o) in vals)

    def notin_(self, values):
        return ~self.in_(values)

    not_in = notin_

    def is_(self, v):
        return Pred(lambda o: self.val(o) is v if v is None or isinstance(v, bool) else self.val(o) == v)

    def isnot(self, v):
        return ~self.is_(v)

    is_not = isnot

    def ilike(self, pat: str):
        rx = re.compile("^" + re.escape(pat).replace("%", ".*").replace("_", ".") + "$", re.I | re.S)
        return Pred(lambda o: self.val(o) is not None and bool(rx.match(str(self.val(o)))))

    like = ilike

    def contains(self, s):
        return Pred(lambda o: self.val(o) is not None and s in self.val(o))

    def desc(self):
        return Order(self, True)

    def asc(self):
        return Order(self, False)

    def nullslast(self):
        return Order(self, False, True)

    def label(self, _name):
        return self


def desc(ref):
    return ref.desc() if isinstance(ref, ColRef) else ref


# ------------------------------------------------------------------ columns and relationships


class Column:
    def __init__(self, *args, **kw):
        self.type = Integer()
        self.fk: Optional[ForeignKey] = None
        for a in args:
            if isinstance(a, ForeignKey):
                self.fk = a
            elif isinstance(a, _Type) or (isinstance(a, type) and issubclass(a, _Type)):
                self.type = _as_type(a)
        self.primary_key = kw.get("primary_key", False)
        self.default = kw.get("default")
        self.server_default = kw.get("server_default")
        self.onupdate = kw.get("onupdate")
        self.name = ""

    def __set_name__(self, owner, name):
        self.name = name
        owner.__columns__ = {**getattr(owner, "__columns__", {}), name: self}

    # storage <-> python
    def dump(self, v):
        if v is None:
            return None
        t = self.type
        if isinstance(t, DateTime):
            if isinstance(v, str):
                v = datetime.fromisoformat(v)
            if isinstance(v, datetime):
                return (v if v.tzinfo else v.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).isoformat()
            if isinstance(v, date):
                return datetime(v.year, v.month, v.day, tzinfo=timezone.utc).isoformat()
        if isinstance(t, Date):
            if isinstance(v, datetime):
                return v.date().isoformat()
            return v.isoformat() if isinstance(v, date) else str(v)[:10]
        if isinstance(t, Time):
            return v.isoformat() if isinstance(v, time) else str(v)
        if isinstance(t, Boolean):
            return bool(v)
        if isinstance(t, Float):
            return float(v)
        if isinstance(t, Integer) and not isinstance(v, bool):
            return int(v)
        return v

    def load(self, v):
        if v is None:
            return None
        t = self.type
        if isinstance(t, DateTime):
            return datetime.fromisoformat(v) if isinstance(v, str) else v
        if isinstance(t, Date):
            return date.fromisoformat(v) if isinstance(v, str) else v
        if isinstance(t, Time):
            return time.fromisoformat(v) if isinstance(v, str) else v
        return v

    def initial(self):
        d = self.default if self.default is not None else self.server_default
        if d is None:
            return None
        if isinstance(d, tuple) and d[:1] == ("func",):
            return _now()
        if callable(d):
            try:
                return d()
            except TypeError:
                return d(None)
        if isinstance(d, str) and isinstance(self.type, Boolean):
            return d.lower() in ("1", "true", "t")
        if isinstance(d, str) and isinstance(self.type, Integer):
            try:
                return int(d)
            except ValueError:
                return d
        if hasattr(d, "text"):  # sqlalchemy text("...") style server_default
            return d.text
        return d

    def __get__(self, obj, cls):
        if obj is None:
            return ColRef(cls, self.name)
        if self.name == "id":
            return obj._n
        if isinstance(self.type, LargeBinary):
            return obj._blob(self.name)
        return self.load(obj._data.get(self.name))

    def __set__(self, obj, v):
        if self.name == "id":
            obj._n = v
            return
        if isinstance(self.type, LargeBinary):
            obj._set_blob(self.name, v)
            return
        obj._data[self.name] = self.dump(v)
        obj._touch()


def deferred(col: Column) -> Column:
    return col


class relationship:
    def __init__(self, target, back_populates: Optional[str] = None, uselist: Optional[bool] = None,
                 order_by=None, foreign_keys=None, primaryjoin=None, **kw):
        self.target_ref, self.back, self.uselist, self.order_by = target, back_populates, uselist, order_by
        self.cascade = kw.get("cascade") or ""
        self.name = ""
        self.owner = None

    def __set_name__(self, owner, name):
        self.name, self.owner = name, owner

    def target(self):
        t = self.target_ref
        return Base.registry[t] if isinstance(t, str) else t

    def _link(self):
        """(kind, column): 'many_to_one' via owner.<fk> → target.id, or 'one_to_many' via target.<fk> → owner.id."""
        tgt = self.target()
        for c in self.owner.__columns__.values():
            if c.fk is not None and c.fk.table == tgt.__tablename__:
                return "m2o", c.name
        for c in tgt.__columns__.values():
            if c.fk is not None and c.fk.table == self.owner.__tablename__:
                return "o2m", c.name
        raise RuntimeError(f"no foreign key between {self.owner.__name__} and {tgt.__name__}")

    def __get__(self, obj, cls):
        if obj is None:
            return self
        kind, col = self._link()
        tgt = self.target()
        sess = obj._session
        if kind == "m2o":
            fid = getattr(obj, col)
            return sess.get(tgt, fid) if fid is not None and sess is not None else None
        if sess is None or obj._n is None:
            kids = obj.__dict__.setdefault("_kids", {})
            if self.name not in kids:
                kids[self.name] = _Children(obj, col)
            lst = kids[self.name]
            return lst if self.uselist is not False else (lst[0] if lst else None)
        rows = sess.query(tgt).filter(getattr(tgt, col) == obj._n)
        ob = self.order_by
        if isinstance(ob, str):
            ob = getattr(Base.registry[ob.split(".")[0]], ob.split(".")[1])
        rows = rows.order_by(ob if ob is not None else tgt.id).all()
        if self.uselist is False:
            return rows[0] if rows else None
        return _Children(obj, col, rows)

    def __set__(self, obj, v):
        kind, col = self._link()
        if kind == "m2o":
            setattr(obj, col, v.id if v is not None else None)
            if v is not None and v._n is None and obj._session is not None:
                obj._session._link_later(obj, col, v)
            return
        lst = _Children(obj, col)
        for child in (v if isinstance(v, (list, tuple)) else [v] if v is not None else []):
            lst.append(child)


class _Children(list):
    """An o2m collection: appending sets the child's foreign key (now, or when the parent is first flushed)."""

    def __init__(self, parent, col, rows=()):
        super().__init__(rows)
        self.parent, self.col = parent, col

    def append(self, child):
        super().append(child)
        p = self.parent
        if p._n is not None:
            setattr(child, self.col, p._n)
            if p._session is not None:
                p._session.add(child)
        else:
            p.__dict__.setdefault("_orphans", []).append((self.col, child))

    def extend(self, it):
        for c in it:
            self.append(c)


# ------------------------------------------------------------------ models


class _Meta(type):
    def __setattr__(cls, name, value):
        super().__setattr__(name, value)
        if hasattr(value, "__set_name__") and isinstance(value, (Column, relationship)):
            value.__set_name__(cls, name)


class Base(metaclass=_Meta):
    """Declarative base: subclasses set __tablename__ and Columns, like SQLAlchemy models."""

    registry: Dict[str, type] = {}
    by_table: Dict[str, type] = {}
    __columns__: Dict[str, Column] = {}
    __tablename__ = ""
    _rec_module = "aimon"
    _rec_kind = ""
    metadata = None

    def __init_subclass__(cls, **kw):
        super().__init_subclass__(**kw)
        cls.__columns__ = dict(getattr(cls, "__columns__", {}))
        for k, v in list(cls.__dict__.items()):
            if isinstance(v, Column):
                cls.__columns__[k] = v
        Base.registry[cls.__name__] = cls
        if cls.__tablename__:
            Base.by_table[cls.__tablename__] = cls
            if not cls.__dict__.get("_rec_kind"):
                cls._rec_kind = re.sub(r"^math_(v2_)?", "", cls.__tablename__)[:40]

    def __init__(self, **kw):
        self._n: Optional[int] = None
        self._data: Dict[str, Any] = {}
        self._rec: Optional[Record] = None
        self._session: Optional["Session"] = None
        self._dirty = False
        self._blobs: Dict[str, bytes] = {}
        for c in self.__columns__.values():
            if c.name != "id":
                v = c.initial()
                if v is not None:
                    if isinstance(c.type, LargeBinary):
                        self._blobs[c.name] = v
                    else:
                        self._data[c.name] = c.dump(v)
        for k, v in kw.items():
            setattr(self, k, v)

    def _touch(self):
        self._dirty = True

    def _blob(self, name):
        if name in self._blobs:
            return self._blobs[name]
        key = self._data.get(f"{name}__key")
        if not key:
            return None
        from ..storage import storage

        b = storage().get(key)
        self._blobs[name] = b
        return b

    def _set_blob(self, name, v):
        self._blobs[name] = v
        self._data.pop(f"{name}__key", None)
        self._dirty = True

    def __repr__(self):
        return f"<{type(self).__name__} {self._n}>"


# ------------------------------------------------------------------ session and query


class Row(tuple):
    """db.query(A.x, A.y) result row: tuple with attribute access."""

    def __new__(cls, names, vals):
        r = super().__new__(cls, vals)
        r._names = names
        return r

    def __getattr__(self, k):
        try:
            return self[self._names.index(k)]
        except ValueError:
            raise AttributeError(k)


class Query:
    def __init__(self, sess: "Session", ents: Tuple):
        self.s = sess
        self.ents = ents
        self.preds: List[Pred] = []
        self.orders: List[Order] = []
        self.lim: Optional[int] = None
        self.off = 0
        self.joined: List[Tuple[type, Optional[Pred]]] = []
        self.opts: Dict[str, Any] = {}
        self._distinct = False

    def _clone(self):
        q = Query(self.s, self.ents)
        q.preds, q.orders, q.lim, q.off = list(self.preds), list(self.orders), self.lim, self.off
        q.joined, q.opts, q._distinct = list(self.joined), dict(self.opts), self._distinct
        q.groups = list(getattr(self, "groups", []))
        return q

    @property
    def model(self):
        e = self.ents[0]
        if isinstance(e, Agg):
            e = e.ref
        return e if isinstance(e, type) else e.model

    def filter(self, *ps):
        q = self._clone()
        q.preds += [p if isinstance(p, Pred) else Pred(lambda o, v=p: v) for p in ps if p is not True]
        return q

    where = filter

    def filter_by(self, **kw):
        return self.filter(*[getattr(self.model, k) == v for k, v in kw.items()])

    def order_by(self, *os):
        q = self._clone()
        for o in os:
            if o is None:
                continue
            q.orders.append(o if isinstance(o, Order) else Order(o))
        return q

    def options(self, *a, **kw):
        return self

    def execution_options(self, **kw):
        q = self._clone()
        q.opts.update(kw)
        return q

    def join(self, model, on=None, *a, **kw):
        q = self._clone()
        q.joined.append((model, on))
        return q

    outerjoin = join

    def limit(self, n):
        q = self._clone()
        q.lim = n
        return q

    def offset(self, n):
        q = self._clone()
        q.off = n
        return q

    def distinct(self, *a):
        q = self._clone()
        q._distinct = True
        return q

    @property
    def column_descriptions(self):
        return [{"expr": e, "name": getattr(e, "name", getattr(e, "__name__", ""))} for e in self.ents]

    def group_by(self, *refs):
        q = self._clone()
        q.groups = list(refs)
        return q

    def having(self, *a):
        return self

    def with_entities(self, *ents):
        q = self._clone()
        q.ents = ents
        return q

    def _rows(self) -> List[Any]:
        base = self.s._all(self.model, self.opts)
        rows: List[Any] = base
        for model, on in self.joined:
            others = self.s._all(model, self.opts)
            nxt = []
            for r in rows:
                for o in others:
                    t = (r if isinstance(r, tuple) else (r,)) + (o,)
                    if on is None or on(t):
                        nxt.append(t)
            rows = nxt
        rows = [r for r in rows if all(p(r) for p in self.preds)]
        for o in reversed(self.orders):
            rows.sort(key=lambda r: (o.nulls_last and o.ref.val(r) is None,) + (_cmp_key(o.ref.val(r)),) if not o.desc
                      else (o.nulls_last and o.ref.val(r) is None, _Rev(_cmp_key(o.ref.val(r)))))
        if not self.orders:
            rows.sort(key=lambda r: (r[0] if isinstance(r, tuple) else r)._n or 0)
        rows = rows[self.off:]
        if self.lim is not None:
            rows = rows[: self.lim]
        return rows

    def _project(self, r):
        objs = r if isinstance(r, tuple) else (r,)
        if len(self.ents) == 1 and isinstance(self.ents[0], type):
            return objs[0]
        out, names = [], []
        for e in self.ents:
            if isinstance(e, type):
                out.append(next(x for x in objs if isinstance(x, e)))
                names.append(e.__name__)
            else:
                out.append(e.val(r))
                names.append(e.name)
        return Row(names, out)

    def _grouped(self):
        rows = self._rows()
        groups = getattr(self, "groups", [])
        buckets: Dict[Any, list] = {}
        for r in rows:
            buckets.setdefault(tuple(_cmp_key(g.val(r)) for g in groups), []).append(r)
        if not groups:
            buckets = {(): rows}
        out = []
        for members in buckets.values():
            vals = [e.over(members) if isinstance(e, Agg) else e.val(members[0]) for e in self.ents]
            out.append(Row([e.name for e in self.ents], vals))
        return out

    def all(self):
        if getattr(self, "groups", None) or any(isinstance(e, Agg) for e in self.ents):
            return self._grouped()
        res = [self._project(r) for r in self._rows()]
        if self._distinct:
            seen, uniq = set(), []
            for x in res:
                k = tuple(x) if isinstance(x, tuple) else id(x)
                if k not in seen:
                    seen.add(k)
                    uniq.append(x)
            res = uniq
        return res

    def __iter__(self):
        return iter(self.all())

    def first(self):
        r = self.limit(1).all()
        return r[0] if r else None

    def one_or_none(self):
        r = self.all()
        return r[0] if r else None

    def one(self):
        r = self.all()
        if len(r) != 1:
            raise LookupError("expected one row")
        return r[0]

    def scalar(self):
        r = self.first()
        if isinstance(r, tuple):
            return r[0]
        return r

    def count(self):
        return len(self._rows())

    def delete(self, synchronize_session=None):
        rows = [r for r in self._rows()]
        for r in rows:
            self.s.delete(r if not isinstance(r, tuple) else r[0])
        return len(rows)

    def update(self, values: Dict, synchronize_session=None):
        rows = self._rows()
        for r in rows:
            o = r if not isinstance(r, tuple) else r[0]
            for k, v in values.items():
                setattr(o, k.name if isinstance(k, ColRef) else k, v)
        return len(rows)

    def get(self, n):
        return self.s.get(self.model, n)


class _Rev:
    def __init__(self, v):
        self.v = v

    def __lt__(self, other):
        return other.v < self.v

    def __eq__(self, other):
        return self.v == other.v


class Session:
    """One request's view of the workspace's legacy data. Writes are flushed to records; the surrounding request
    commits (or rolls back) the real database transaction."""

    criteria: Dict[type, Callable[["Session", Dict[str, Any]], Optional[Pred]]] = {}

    def __init__(self, ctx: ToolContext):
        self.ctx = ctx
        self.db = ctx.db
        self.ident: Dict[Tuple[type, int], Base] = {}
        self.pending: List[Base] = []
        self.loaded: Dict[type, bool] = {}
        self.touched: Dict[Any, Optional[int]] = {}  # record id -> version before this request (None = created)
        self._later: List[Tuple[Base, str, Base]] = []

    # --- loading
    def _wrap(self, model: type, rec: Record) -> Base:
        key = (model, rec.n)
        o = self.ident.get(key)
        if o is None:
            o = model.__new__(model)
            o._n, o._data, o._rec, o._session, o._dirty, o._blobs = rec.n, dict(rec.data), rec, self, False, {}
            self.ident[key] = o
        return o

    def _all(self, model: type, opts: Optional[Dict] = None) -> List[Base]:
        self.flush()
        if not self.loaded.get(model):
            q = select(Record).where(Record.workspace_id == self.ctx.workspace_id, Record.module_id == model._rec_module,
                                     Record.kind == model._rec_kind, Record.deleted_at.is_(None))
            for rec in self.db.execute(q).scalars():
                self._wrap(model, rec)
            self.loaded[model] = True
        rows = [o for (m, _), o in self.ident.items() if m is model and o._rec is not None and o._rec.deleted_at is None]
        crit = self.criteria.get(model)
        if crit is not None:
            p = crit(self, opts or {})
            if p is not None:
                rows = [o for o in rows if p(o)]
        return rows

    def query(self, *ents) -> Query:
        return Query(self, ents)

    def get(self, model: type, n, **kw):
        if n is None:
            return None
        try:
            n = int(n)
        except (TypeError, ValueError):
            return None
        self.flush()
        o = self.ident.get((model, n))
        if o is None:
            rec = self.db.execute(select(Record).where(Record.workspace_id == self.ctx.workspace_id, Record.n == n,
                                                       Record.module_id == model._rec_module, Record.kind == model._rec_kind,
                                                       Record.deleted_at.is_(None))).scalar_one_or_none()
            if rec is None:
                return None
            o = self._wrap(model, rec)
        if o._rec is not None and o._rec.deleted_at is not None:
            return None
        crit = self.criteria.get(model)
        if crit is not None and kw.get("options") is None:
            p = crit(self, {})
            if p is not None and not p(o):
                return None
        return o

    # --- writing
    def add(self, o: Base):
        if o._session is None:
            o._session = self
            self.pending.append(o)

    def add_all(self, objs: Iterable[Base]):
        for o in objs:
            self.add(o)

    def _link_later(self, obj, col, target):
        self._later.append((obj, col, target))

    def delete(self, o: Base):
        if o._rec is None:
            if o in self.pending:
                self.pending.remove(o)
            return
        self.flush()
        self.touched.setdefault(o._rec.id, o._rec.version)
        R.delete(self.ctx, o._rec)
        # cascade like the legacy "all, delete-orphan" relationships
        for name, rel in _relationships(type(o)):
            if "delete" not in rel.cascade:
                continue
            try:
                kind, _ = rel._link()
            except RuntimeError:
                continue
            if kind == "o2m":
                v = getattr(o, name)
                for child in (v if isinstance(v, list) else [v] if v is not None else []):
                    if child._rec is not None and child._rec.deleted_at is None:
                        self.delete(child)

    def _data_for_write(self, o: Base) -> Dict[str, Any]:
        from ..storage import storage

        for name, blob in list(o._blobs.items()):
            if blob is not None and not o._data.get(f"{name}__key"):
                h = hashlib.sha256(blob).hexdigest()
                key = f"{self.ctx.workspace_id}/aimon/{h}"
                storage().put(key, blob)
                o._data[f"{name}__key"] = key
        for c in type(o).__columns__.values():
            if c.onupdate is not None and o._rec is not None and o._dirty:
                o._data[c.name] = c.dump(_now())
        return json.loads(json.dumps(o._data, default=str))

    def flush(self):
        while self.pending:
            o = self.pending.pop(0)
            subj = None
            rec = R.create(self.ctx, o._rec_module, o._rec_kind, self._data_for_write(o), subject_id=subj)
            o._rec, o._n, o._dirty = rec, rec.n, False
            self.ident[(type(o), rec.n)] = o
            self.touched.setdefault(rec.id, None)
            for col, child in o.__dict__.pop("_orphans", []):
                setattr(child, col, rec.n)
                if child._session is None:
                    child._session = self
                    self.pending.append(child)
            o.__dict__.pop("_kids", None)
            for obj, col, target in [x for x in self._later if x[2] is o]:
                setattr(obj, col, rec.n)
        self._later = [x for x in self._later if x[2]._n is None]
        for o in list(self.ident.values()):
            if o._dirty and o._rec is not None and o._rec.deleted_at is None:
                data = self._data_for_write(o)
                if data != o._rec.data:
                    self.touched.setdefault(o._rec.id, o._rec.version)
                    R.update(self.ctx, o._rec, data)
                o._dirty = False

    def commit(self):
        self.flush()

    def refresh(self, o, *a, **kw):
        self.flush()

    def rollback(self):
        self.pending.clear()
        for o in self.ident.values():
            if o._rec is not None:
                o._data, o._dirty, o._blobs = dict(o._rec.data), False, {}

    def expire_all(self):
        pass

    def expunge(self, o):
        pass

    def close(self):
        pass

    def execute(self, *a, **kw):
        raise NotImplementedError("raw SQL is not available on STUDIO records")


def _relationships(model: type):
    for k in dir(model):
        v = getattr(model, k, None)
        if isinstance(v, relationship):
            yield k, v


def inspect(obj):
    class _S:
        session = obj._session
    return _S()


class _Load:
    """selectinload(...).selectinload(...): loading hints mean nothing to the records session."""

    def __getattr__(self, name):
        return lambda *a, **kw: self


def selectinload(*a, **kw):
    return _Load()


joinedload = selectinload
with_loader_criteria = selectinload


class SQLAlchemyError(Exception): ...


class IntegrityError(SQLAlchemyError): ...


class Select: ...


class _Event:
    def listens_for(self, *a, **kw):
        return lambda fn: fn


event = _Event()
