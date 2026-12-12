"""Thin Gemini client for 2.0, carried over from 1.0's ``vocabulary_gemini.py``.

Same call shape as 1.0 (``client.interactions.create`` with a JSON schema), same key redaction
and quota handling. Adds token counting and a cost estimate so every call can be logged.
Nothing here raises for the caller to crash on: failures come back as ``GeminiResult(ok=False)``.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from dataclasses import dataclass, field
from typing import Any, List, Optional, Tuple

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "gemini-2.5-flash-lite"
TIMEOUT_MS = 30_000


def model_name() -> str:
    return os.getenv("GEMINI_LESSON_MODEL") or os.getenv("GEMINI_VOCAB_MODEL") or DEFAULT_MODEL


def enabled() -> bool:
    return bool(os.getenv("GEMINI_API_KEY"))


def prices() -> Tuple[float, float]:
    """USD per 1M tokens (input, output). Defaults are flash-lite list prices; override with env."""
    try:
        return (
            float(os.getenv("GEMINI_PRICE_INPUT_PER_M", "0.10")),
            float(os.getenv("GEMINI_PRICE_OUTPUT_PER_M", "0.40")),
        )
    except ValueError:
        return 0.10, 0.40


def cost_usd(input_tokens: int, output_tokens: int, thinking_tokens: int) -> float:
    pin, pout = prices()
    return round(input_tokens / 1e6 * pin + (output_tokens + thinking_tokens) / 1e6 * pout, 6)


# ---------------------------------------------------------------- from 1.0


def safe_error_message(exc: Exception) -> str:
    raw = getattr(exc, "message", None) or str(exc)
    message = " ".join(str(raw).split())
    key = os.getenv("GEMINI_API_KEY")
    if key:
        message = message.replace(key, "[REDACTED]")
    message = re.sub(r"(?i)\b(api[_-]?key|key|token|authorization|password)\s*[:=]\s*[^&\s,;]+", r"\1=[REDACTED]", message)
    return message[:300]


def status_code_of(exc: Exception) -> Optional[Any]:
    for attr in ("status_code", "code", "status"):
        v = getattr(exc, attr, None)
        if isinstance(v, int) or (isinstance(v, str) and v.isdigit()):
            return v
    resp = getattr(exc, "response", None)
    v = getattr(resp, "status_code", None)
    return v if isinstance(v, (int, str)) else None


# ---------------------------------------------------------------- usage


INPUT_KEYS = ("total_input_tokens", "input_tokens", "prompt_token_count", "input_token_count")
OUTPUT_KEYS = ("total_output_tokens", "output_tokens", "candidates_token_count", "output_token_count")
THINK_KEYS = ("total_thought_tokens", "thoughts_token_count", "thought_tokens", "reasoning_tokens")


def _first_int(obj: Any, keys) -> Optional[int]:
    for k in keys:
        v = obj.get(k) if isinstance(obj, dict) else getattr(obj, k, None)
        if isinstance(v, (int, float)) and v >= 0:
            return int(v)
    return None


def usage_of(resp: Any) -> Optional[Tuple[int, int, int]]:
    for holder in (getattr(resp, "usage", None), getattr(resp, "usage_metadata", None), resp):
        if holder is None:
            continue
        i = _first_int(holder, INPUT_KEYS)
        o = _first_int(holder, OUTPUT_KEYS)
        if i is not None and o is not None:
            return i, o, _first_int(holder, THINK_KEYS) or 0
    return None


def estimate_tokens(text: str) -> int:
    # Korean-heavy JSON runs roughly 2–3 characters per token; lean high so the estimate is safe.
    return max(1, round(len(text) / 2.2))


# ---------------------------------------------------------------- call


# ---------------------------------------------------------------- response handling

# What went wrong, so the screen and the log can say which of these it was.
ERROR_TEXT = {
    "no_key": "GEMINI_API_KEY가 설정돼 있지 않아요.",
    "no_sdk": "google-genai 패키지가 설치돼 있지 않아요.",
    "api_error": "Gemini API 호출에 실패했어요.",
    "quota": "Gemini 사용량 한도에 걸렸어요. 잠시 뒤 다시 해 주세요.",
    "timeout": "Gemini 응답이 늦어서 멈췄어요. 다시 해 주세요.",
    "blocked": "Gemini가 이 내용을 분석하지 않았어요 (안전·저작권 필터).",
    "empty": "Gemini 응답에 내용이 없어요.",
    "truncated": "Gemini 응답이 길이 제한에 걸려 중간에 끊겼어요.",
    "json": "Gemini 응답을 JSON으로 읽지 못했어요.",
    "format": "Gemini 응답 형식이 예상과 달라요.",
}
OK_FINISH = {"", "STOP", "FINISH_REASON_UNSPECIFIED", "COMPLETED"}
TRUNCATED_FINISH = {"MAX_TOKENS", "INCOMPLETE"}
MAX_OUTPUT_CAP = 65_536


@dataclass
class GeminiResult:
    ok: bool
    data: Optional[dict] = None
    error: Optional[str] = None
    status: Optional[Any] = None
    input_tokens: int = 0
    output_tokens: int = 0
    thinking_tokens: int = 0
    estimated_usage: bool = False
    latency_ms: int = 0
    model: str = field(default_factory=model_name)
    # Why it failed (a key of ERROR_TEXT), and whether ``data`` holds the items that did come through.
    code: Optional[str] = None
    partial: bool = False
    finish_reason: Optional[str] = None
    attempts: int = 1
    diag: dict = field(default_factory=dict)


def _enum_text(v: Any) -> str:
    if v is None:
        return ""
    v = getattr(v, "value", None) or getattr(v, "name", None) or v
    return str(v).split(".")[-1].upper()


def extract_text(resp: Any) -> Tuple[str, dict]:
    """Text of the first candidate (thoughts skipped) plus what is known about how it ended.

    Works for ``models.generate_content`` (candidates → content.parts) and ``interactions.create``
    (status + output_text) without relying on ``response.text``, which hides why it is empty.
    """
    info: dict = {}
    feedback = getattr(resp, "prompt_feedback", None)
    if feedback is not None and getattr(feedback, "block_reason", None):
        info["block_reason"] = _enum_text(feedback.block_reason)
    status = getattr(resp, "status", None)
    if isinstance(status, str):
        info["status"] = status
        if status == "incomplete":
            info["finish_reason"] = "INCOMPLETE"
        elif status not in ("completed", ""):
            info["finish_reason"] = status.upper()
    candidates = getattr(resp, "candidates", None)
    if isinstance(candidates, list):
        info["candidates"] = len(candidates)
        if candidates:
            cand = candidates[0]
            info["finish_reason"] = _enum_text(getattr(cand, "finish_reason", None))
            if getattr(cand, "finish_message", None):
                info["finish_message"] = str(cand.finish_message)[:120]
            content = getattr(cand, "content", None)
            parts = getattr(content, "parts", None) or []
            texts, thoughts, other = [], 0, 0
            for part in parts:
                t = getattr(part, "text", None)
                if getattr(part, "thought", None):
                    thoughts += 1
                elif isinstance(t, str):
                    texts.append(t)
                else:
                    other += 1
            info.update(parts=len(parts), thought_parts=thoughts, other_parts=other)
            text = "".join(texts)
            info["chars"] = len(text)
            return text, info
    for attr in ("output_text", "text"):
        try:
            v = getattr(resp, attr, None)
        except Exception:  # some SDK properties raise on odd responses
            v = None
        if isinstance(v, str):
            info["chars"] = len(v)
            return v, info
    info["chars"] = 0
    return "", info


FENCE = re.compile(r"```[ \t]*(?:json|JSON)?[ \t]*\n?(.*?)```", re.S)


def parse_json(text: str) -> Tuple[Optional[Any], Optional[str]]:
    """JSON from a model reply: plain, inside ```json fences, or with words around it."""
    t = (text or "").strip().lstrip("\ufeff")
    if not t:
        return None, "empty text"
    m = FENCE.search(t)
    if m and m.group(1).strip():
        t = m.group(1).strip()
    elif t.startswith("```"):  # opening fence with no closing one (cut off)
        t = t.split("\n", 1)[1] if "\n" in t else ""
    try:
        return json.loads(t), None
    except json.JSONDecodeError as exc:
        first_error = f"{exc.msg} at char {exc.pos} of {len(t)}"
    starts = [i for i in (t.find("{"), t.find("[")) if i >= 0]
    if starts:
        try:
            data, _end = json.JSONDecoder().raw_decode(t[min(starts):])
            return data, None
        except json.JSONDecodeError:
            pass
    return None, first_error


def salvage_items(text: str, list_key: str) -> Tuple[List[dict], dict]:
    """Complete objects from ``"list_key": [ … `` in a reply that was cut off, plus simple top-level values."""
    t = (text or "").strip()
    m = FENCE.search(t)
    if m:
        t = m.group(1)
    found = re.search(r'"%s"\s*:\s*\[' % re.escape(list_key), t)
    items: List[dict] = []
    if found:
        dec = json.JSONDecoder()
        i = found.end()
        while i < len(t):
            while i < len(t) and t[i] in " \t\r\n,":
                i += 1
            if i >= len(t) or t[i] != "{":
                break
            try:
                obj, i = dec.raw_decode(t, i)
            except json.JSONDecodeError:
                break  # the last object was cut in the middle
            if isinstance(obj, dict):
                items.append(obj)
    meta: dict = {}
    for k, v in re.findall(r'"(\w+)"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+|null)', t[: found.start()] if found else ""):
        try:
            meta.setdefault(k, json.loads(v))
        except json.JSONDecodeError:
            pass
    return items, meta


def _api_code(message: str, status: Any) -> str:
    low = message.lower()
    if "429" in message or "RESOURCE_EXHAUSTED" in message or "quota" in low:
        return "quota"
    if "timeout" in low or "timed out" in low or "deadline" in low:
        return "timeout"
    return "api_error"


def _transient(message: str, status: Any) -> bool:
    s = str(status or "")
    return s.startswith("5") or any(w in message for w in ("UNAVAILABLE", "INTERNAL", "overloaded", "503", "500"))


def generate_json(
    instruction: str,
    payload: dict,
    schema: dict,
    images: Optional[List[Tuple]] = None,
    max_output_tokens: int = 2048,
    model: Optional[str] = None,
    list_key: Optional[str] = None,
    purpose: str = "ai",
    retries: int = 1,
) -> GeminiResult:
    """One structured call, retried once when the reply is empty, cut off or not JSON.

    ``images`` are (bytes, mime) or (bytes, mime, label); a label is sent as text right before its
    file so the model knows which file is which. With ``list_key``, a reply that stays cut off
    comes back as ``partial`` with the complete items it did contain, never as a success.
    """
    model = model or model_name()
    key = os.getenv("GEMINI_API_KEY")
    if not key:
        return GeminiResult(ok=False, code="no_key", error=ERROR_TEXT["no_key"], model=model)
    try:
        from google import genai
    except Exception:  # pragma: no cover - dependency guard
        return GeminiResult(ok=False, code="no_sdk", error=ERROR_TEXT["no_sdk"], model=model)

    body = json.dumps({"instruction": instruction, **payload}, ensure_ascii=False)
    started = time.monotonic()
    budget = max(256, int(max_output_tokens))
    tokens = [0, 0, 0]
    estimated = False
    attempts: List[dict] = []
    code: Optional[str] = None
    status = None
    text = ""
    info: dict = {}
    parse_error: Optional[str] = None
    data: Any = None

    try:
        client = genai.Client(api_key=key, http_options={"timeout": TIMEOUT_MS})
    except Exception as exc:
        message = safe_error_message(exc)
        logger.warning("Gemini %s client failed: model=%s error_type=%s message=%s", purpose, model, type(exc).__name__, message)
        return GeminiResult(ok=False, code="api_error", error=ERROR_TEXT["api_error"], model=model)

    for attempt in range(retries + 1):
        code, parse_error, data, status = None, None, None, None
        try:
            if images:
                from google.genai import types

                parts = [types.Part.from_text(text=body)]
                for item in images:
                    if len(item) > 2 and item[2]:
                        parts.append(types.Part.from_text(text=str(item[2])))
                    parts.append(types.Part.from_bytes(data=item[0], mime_type=item[1]))
                resp = client.models.generate_content(
                    model=model,
                    contents=parts,
                    config={"response_mime_type": "application/json", "temperature": 0.2, "max_output_tokens": budget},
                )
            elif hasattr(client, "interactions"):
                # Same call 1.0 uses for vocabulary review.
                resp = client.interactions.create(
                    model=model,
                    input=body,
                    response_format={"type": "text", "mime_type": "application/json", "schema": schema},
                    generation_config={"max_output_tokens": budget, "temperature": 0.2},
                )
            else:  # older SDK
                resp = client.models.generate_content(
                    model=model,
                    contents=body,
                    config={"response_mime_type": "application/json", "temperature": 0.2, "max_output_tokens": budget},
                )
        except Exception as exc:
            message = safe_error_message(exc)
            status = status_code_of(exc)
            code = _api_code(message, status)
            attempts.append({"code": code, "status": status, "error_type": type(exc).__name__, "budget": budget})
            logger.warning("Gemini %s call failed: model=%s attempt=%d error_type=%s status=%s message=%s",
                           purpose, model, attempt + 1, type(exc).__name__, status, message)
            if attempt < retries and _transient(message, status):
                continue
            break

        text, info = extract_text(resp)
        usage = usage_of(resp)
        if usage is None:
            estimated = True
            usage = (estimate_tokens(body), estimate_tokens(text), 0)
        tokens = [tokens[0] + usage[0], tokens[1] + usage[1], tokens[2] + usage[2]]
        finish = info.get("finish_reason", "")
        if info.get("status") in ("failed", "cancelled"):
            code = "api_error"
        elif info.get("block_reason") or (finish and finish not in OK_FINISH | TRUNCATED_FINISH):
            code = "blocked"
        elif not text.strip():
            code = "truncated" if finish in TRUNCATED_FINISH else "empty"
        else:
            data, parse_error = parse_json(text)
            if finish in TRUNCATED_FINISH:
                code = "truncated"  # even if it happens to parse, it is not the whole answer
            elif data is None:
                code = "json"
            elif not isinstance(data, dict) or (list_key and not isinstance(data.get(list_key), list)):
                code = "format"
        attempts.append({"code": code or "ok", "finish_reason": finish or None, "budget": budget,
                         "in": usage[0], "out": usage[1], "think": usage[2], **{k: v for k, v in info.items() if k != "finish_reason"},
                         **({"parse_error": parse_error} if parse_error else {})})
        if code is None:
            break
        logger.warning(
            "Gemini %s reply unusable: code=%s model=%s attempt=%d finish=%s block=%s parts=%s chars=%s in=%s out=%s think=%s parse_error=%s",
            purpose, code, model, attempt + 1, finish or None, info.get("block_reason"), info.get("parts"), info.get("chars"),
            usage[0], usage[1], usage[2], parse_error,
        )
        if code in ("blocked", "format") or attempt >= retries:
            break
        if code == "truncated":
            if budget >= MAX_OUTPUT_CAP:
                break
            budget = min(MAX_OUTPUT_CAP, budget * 2)

    latency = int((time.monotonic() - started) * 1000)
    common = dict(
        input_tokens=tokens[0], output_tokens=tokens[1], thinking_tokens=tokens[2], estimated_usage=estimated,
        latency_ms=latency, model=model, attempts=len(attempts), finish_reason=info.get("finish_reason") or None,
        diag={"code": code or "ok", "attempts": attempts},
    )
    if code is None:
        return GeminiResult(ok=True, data=data, **common)
    if list_key and code in ("truncated", "json", "blocked"):
        items, meta = salvage_items(text, list_key)
        if items:
            return GeminiResult(ok=False, partial=True, code=code, error=ERROR_TEXT[code],
                                data={**meta, list_key: items}, status=status, **common)
    return GeminiResult(ok=False, code=code, error=ERROR_TEXT[code], status=status, **common)
