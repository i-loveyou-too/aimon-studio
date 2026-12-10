"""Korean particles chosen by the last syllable (받침), so messages read naturally: 문항을, 체크리스트를."""


def _has_final(word: str, rieul_ok: bool = False) -> bool:
    w = word.rstrip(" '\"’”)]")
    if not w:
        return False
    c = w[-1]
    if "가" <= c <= "힣":
        jong = (ord(c) - 0xAC00) % 28
        return jong != 0 and not (rieul_ok and jong == 8)
    if c.isdigit():
        return c in "013678"
    return c.lower() in "lmnr"


def eul(w: str) -> str:
    return w + ("을" if _has_final(w) else "를")


def iga(w: str) -> str:
    return w + ("이" if _has_final(w) else "가")


def euro(w: str) -> str:
    return w + ("으로" if _has_final(w, rieul_ok=True) else "로")


def repr_q(w: str) -> str:
    return f"'{w}'"
