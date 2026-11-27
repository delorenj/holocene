#!/usr/bin/env python3
"""Render one manually simplified contour from the provider image into Android launcher assets."""
from pathlib import Path
import hashlib
import io
import json
import math
import subprocess
import xml.etree.ElementTree as ET

from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parent
AUTO = ROOT.parent
RES = AUTO / "app/src/main/res"
EVIDENCE = AUTO / "icon-evidence/holoc-74"
EVIDENCE.mkdir(parents=True, exist_ok=True)
INK, CREAM = "#681f34", "#f1f0eb"
SHAPE = "M34,48 L50,30 L50,44 L44,50 L44,54 L64,54 L64,50 L58,44 L58,30 L74,48 L74,78 L64,78 L64,65 L44,65 L44,78 L34,78 Z"
ANDROID = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID)


def save_text(rel, text):
    file = RES / rel
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)


def vector(color):
    return (f'<vector xmlns:android="{ANDROID}" android:width="108dp" android:height="108dp" '
            'android:viewportWidth="108" android:viewportHeight="108">\n'
            f'    <path android:fillColor="{color}" android:pathData="{SHAPE}" />\n</vector>\n')


save_text("drawable/ic_auto_foreground.xml", vector(INK))
save_text("drawable/ic_auto_monochrome.xml", vector("#FFFFFFFF"))
save_text("drawable/ic_auto_background.xml", f'<vector xmlns:android="{ANDROID}" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">\n    <path android:fillColor="{CREAM}" android:pathData="M0,0h108v108h-108z" />\n</vector>\n')
for name in ("ic_launcher", "ic_launcher_round"):
    save_text(f"mipmap-anydpi-v26/{name}.xml", f'<adaptive-icon xmlns:android="{ANDROID}">\n    <background android:drawable="@drawable/ic_auto_background" />\n    <foreground android:drawable="@drawable/ic_auto_foreground" />\n    <monochrome android:drawable="@drawable/ic_auto_monochrome" />\n</adaptive-icon>\n')

# Render real vector source with librsvg then composite launcher shape at exact sizes.
def mark(size, monochrome=False):
    svg = (ROOT / "auto-mark.svg").read_text().replace(INK, "#ffffff" if monochrome else INK)
    result = subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size)], input=svg.encode(), capture_output=True, check=True)
    return Image.open(io.BytesIO(result.stdout)).convert("RGBA")


def icon(size, mask, surround, monochrome=False):
    scale = 8
    n = size * scale
    bg = CREAM if not monochrome else ("#ffffff" if surround == "light" else "#242228")
    # Adaptive layers use a 108-unit viewport; launchers reveal its central 72-unit viewport.
    layer_size = n * 3 // 2
    crop = (n // 4, n // 4, n // 4 + n, n // 4 + n)
    fg = mark(layer_size, monochrome=monochrome).crop(crop)
    if monochrome:
        # Simulated themed icon: OS chooses the themed tint, not embedded icon pixels.
        tint = "#681f34" if surround == "light" else "#f1f0eb"
        alpha = fg.getchannel("A")
        fg = Image.new("RGBA", (n, n), tint)
        fg.putalpha(alpha)
    base = Image.new("RGBA", (n, n), surround == "light" and "#dfded9" or "#121210")
    tile = Image.new("RGBA", (n, n), bg)
    tile.alpha_composite(fg)
    shape = Image.new("L", (n, n), 0)
    draw = ImageDraw.Draw(shape)
    if mask == "circle":
        draw.ellipse((0, 0, n - 1, n - 1), fill=255)
    else:
        draw.rounded_rectangle((0, 0, n - 1, n - 1), radius=int(n * .23), fill=255)
    base.paste(tile, (0, 0), shape)
    return base.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)

# Legacy densities: mipmap-anydpi-v26 adaptive entries take precedence at API 26+.
for density, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
    for suffix, mask in (("ic_launcher", "rounded"), ("ic_launcher_round", "circle")):
        out = RES / f"mipmap-{density}/{suffix}.png"
        out.parent.mkdir(parents=True, exist_ok=True)
        icon(px, mask, "light").save(out)

source = Image.open(ROOT / "fal-original.png").convert("RGB")
source.save(EVIDENCE / "provider-original.png")
mark(864).save(EVIDENCE / "auto-mark-large.png")
parent = AUTO.parent.parent / "design/project/assets/Logos/33god-mark.svg"
subprocess.run(["rsvg-convert", "-w", "384", "-h", "384", "-o", str(EVIDENCE / "parent-reference.png"), str(parent)], check=True)
for size in (32, 48):
    for mask in ("circle", "rounded"):
        for surround in ("light", "dark"):
            for theme in ("color", "monochrome"):
                icon(size, mask, surround, theme == "monochrome").save(EVIDENCE / f"{size}-{mask}-{surround}-{theme}.png")

# Contact sheet preserves exact-size examples and adds a scaled-nearest neighbor companion.
from PIL import ImageFont
font = ImageFont.load_default()
examples = [f"{size}-{mask}-{surround}-{theme}.png" for size in (32, 48)
            for mask in ("circle", "rounded") for surround in ("light", "dark")
            for theme in ("color", "monochrome")]
sheet = Image.new("RGB", (960, 2190), "#eeeeea")
draw = ImageDraw.Draw(sheet)
draw.text((16, 12), "HOLOC-74   Auto launcher / exact candidate / LOCAL REVIEW", fill="#211f20", font=font)
for idx, name in enumerate(examples):
    col, row = idx % 4, idx // 4
    x, y = 18 + col * 235, 55 + row * 265
    img = Image.open(EVIDENCE / name)
    sheet.paste(img, (x, y + 16))
    sheet.paste(img.resize((176, 176), Image.Resampling.NEAREST), (x, y + 60))
    draw.text((x, y), name.replace(".png", ""), fill="#211f20", font=font)
sheet.save(EVIDENCE / "pixel-sheet.png")

for name, image in (("provider", source), ("mark", Image.open(EVIDENCE / "auto-mark-large.png")),
                    ("reference", Image.open(EVIDENCE / "parent-reference.png"))):
    image.thumbnail((440, 440))
    image.save(EVIDENCE / f"{name}-review.png")

checks = {}
for file in sorted([*RES.glob("drawable/ic_auto_*.xml"), *RES.glob("mipmap-*/ic_launcher*"), *EVIDENCE.glob("*.png")]):
    checks[str(file.relative_to(AUTO))] = hashlib.sha256(file.read_bytes()).hexdigest()
(EVIDENCE / "hashes.json").write_text(json.dumps(checks, indent=2) + "\n")
# Strictly verify shape bounding box is in the centered 33-unit radius (not a pixel review).
coords = [(34,48),(50,30),(50,44),(44,50),(44,54),(64,54),(64,50),(58,44),(58,30),
          (74,48),(74,78),(64,78),(64,65),(44,65),(44,78),(34,78)]
assert max(math.hypot(x - 54, y - 54) for x, y in coords) < 33
print("Rendered", len(checks), "hashed launcher/evidence files; farthest contour radius", round(max(math.hypot(x - 54, y - 54) for x,y in coords),2))
