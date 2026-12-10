"""RFC 6902 JSON Patch (add, remove, replace, move, copy, test) — pure functions, input is never mutated."""

from __future__ import annotations

import copy
from typing import Any, List


class PatchError(ValueError):
    pass


def _tokens(path: str) -> List[str]:
    if path == "":
        return []
    if not path.startswith("/"):
        raise PatchError(f"path must start with '/': {path!r}")
    return [t.replace("~1", "/").replace("~0", "~") for t in path[1:].split("/")]


def _index(container: list, token: str, *, allow_end: bool) -> int:
    if token == "-" and allow_end:
        return len(container)
    if not token.isdigit() or (len(token) > 1 and token.startswith("0")):
        raise PatchError(f"bad array index {token!r}")
    i = int(token)
    if i > len(container) or (i == len(container) and not allow_end):
        raise PatchError(f"array index {i} out of range")
    return i


def _parent(doc: Any, tokens: List[str]):
    cur = doc
    for t in tokens[:-1]:
        if isinstance(cur, dict):
            if t not in cur:
                raise PatchError(f"missing key {t!r}")
            cur = cur[t]
        elif isinstance(cur, list):
            cur = cur[_index(cur, t, allow_end=False)]
        else:
            raise PatchError("path goes through a scalar")
    return cur, tokens[-1]


def get(doc: Any, path: str) -> Any:
    cur = doc
    for t in _tokens(path):
        if isinstance(cur, dict):
            if t not in cur:
                raise PatchError(f"missing key {t!r}")
            cur = cur[t]
        elif isinstance(cur, list):
            cur = cur[_index(cur, t, allow_end=False)]
        else:
            raise PatchError("path goes through a scalar")
    return cur


def _add(doc: Any, path: str, value: Any) -> Any:
    tokens = _tokens(path)
    if not tokens:
        return value
    parent, key = _parent(doc, tokens)
    if isinstance(parent, dict):
        parent[key] = value
    elif isinstance(parent, list):
        parent.insert(_index(parent, key, allow_end=True), value)
    else:
        raise PatchError("cannot add into a scalar")
    return doc


def _remove(doc: Any, path: str) -> Any:
    tokens = _tokens(path)
    if not tokens:
        raise PatchError("cannot remove the whole document")
    parent, key = _parent(doc, tokens)
    if isinstance(parent, dict):
        if key not in parent:
            raise PatchError(f"missing key {key!r}")
        del parent[key]
    elif isinstance(parent, list):
        del parent[_index(parent, key, allow_end=False)]
    else:
        raise PatchError("cannot remove from a scalar")
    return doc


def apply_patch(doc: Any, ops: List[dict]) -> Any:
    out = copy.deepcopy(doc)
    for op in ops:
        kind = op.get("op")
        path = op.get("path")
        if not isinstance(path, str):
            raise PatchError("op needs a path")
        if kind == "add":
            out = _add(out, path, copy.deepcopy(op["value"]))
        elif kind == "remove":
            out = _remove(out, path)
        elif kind == "replace":
            get(out, path)
            out = _add(_remove(out, path), path, copy.deepcopy(op["value"])) if _tokens(path) else copy.deepcopy(op["value"])
        elif kind == "move":
            frm = op["from"]
            if path.startswith(frm + "/"):
                raise PatchError("cannot move into own child")
            value = get(out, frm)
            out = _add(_remove(out, frm), path, value)
        elif kind == "copy":
            out = _add(out, path, copy.deepcopy(get(out, op["from"])))
        elif kind == "test":
            if get(out, path) != op.get("value"):
                raise PatchError(f"test failed at {path}")
        else:
            raise PatchError(f"unknown op {kind!r}")
    return out
