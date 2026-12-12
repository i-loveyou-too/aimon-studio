import json, os, sys
from PIL import Image, ImageChops
OUT = "/tmp/cap/out"; SBS = "/tmp/cap/sbs"; os.makedirs(SBS, exist_ok=True)
rows = []
names = sorted({f.rsplit("-", 2)[0] + "|" + f.rsplit("-", 2)[1] for f in os.listdir(OUT) if f.endswith("-legacy.png")})
for key in names:
    n, w = key.split("|")
    a, b = f"{OUT}/{n}-{w}-legacy.png", f"{OUT}/{n}-{w}-studio.png"
    if not os.path.exists(b): continue
    A, B = Image.open(a).convert("RGB"), Image.open(b).convert("RGB")
    h = max(A.height, B.height)
    A2, B2 = Image.new("RGB", (A.width, h), "white"), Image.new("RGB", (B.width, h), "white")
    A2.paste(A); B2.paste(B)
    d = ImageChops.difference(A2, B2).convert("L").point(lambda v: 255 if v > 24 else 0)
    ratio = sum(1 for v in d.getdata() if v) / (A2.width * h)
    rows.append({"page": n, "w": int(w), "legacy_h": A.height, "studio_h": B.height, "diff_pct": round(ratio * 100, 2)})
    c = Image.new("RGB", (A.width * 2 + 24, min(h, 4000)), (230, 230, 230)); c.paste(A2, (0, 0)); c.paste(B2, (A.width + 24, 0))
    if int(w) == 1440: c = c.resize((c.width // 2, c.height // 2))
    c.save(f"{SBS}/{n}-{w}.png")
json.dump(rows, open("/tmp/cap/diff.json", "w"), indent=1)
for r in rows: print(r)
