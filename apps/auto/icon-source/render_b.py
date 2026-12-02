#!/usr/bin/env python3
"""
Render concept B launcher assets.
A round seal with an H excavated from its center. The empty space is the identity.
"""
from pathlib import Path
import hashlib
import io
import json
import subprocess
from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parent
AUTO = ROOT.parent
RES = AUTO / "app/src/main/res"
EVIDENCE = AUTO / "icon-evidence/holoc-87"

INK, CREAM = "#68283D", "#F5F0E5"

def save_text(rel, text):
    file = RES / rel
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)

def mark(size, monochrome=False):
    """Render the concept B mark at the given size."""
    light_path = ROOT / "b-light.svg"
    dark_path = Path("/tmp/b-dark.svg")
    svg_path = light_path if not monochrome else dark_path
    svg = svg_path.read_text() if isinstance(svg_path, Path) else svg_path
    result = subprocess.run([
        "rsvg-convert",
        "-w", str(size),
        "-h", str(size)
    ], input=svg.encode(), capture_output=True, check=True)
    return Image.open(io.BytesIO(result.stdout)).convert("RGBA")

def icon(size, mask, surround, monochrome=False):
    """Render a single icon for Android launcher."""
    scale = 8
    n = size * scale
    bg = CREAM if not monochrome else (
        "#ffffff" if surround == "light" else "#242228"
    )
    # Launcher reveal from adaptive icon
    layer_size = n * 3 // 2
    crop = (n // 4, n // 4, n // 4 + n, n // 4 + n)
    fg = mark(layer_size, monochrome=monochrome).crop(crop)
    if monochrome:
        # Simulated themed icon: OS chooses the themed tint, not embedded icon pixels.
        tint = "#68283D" if surround == "light" else "#F5F0E5"
        alpha = fg.getchannel("A")
        fg = Image.new("RGBA", (n, n), tint)
        fg.putalpha(alpha)
    base = Image.new("RGBA", (n, n), surround == "light" and "#dfded9" or "#121210")
    tile = Image.new("RGBA", (n, n), bg)
    if monochrome:
        # Masking in monochrome mode
        tile.paste(fg, (0, 0), fg)
    else:
        tile.alpha_composite(fg)
    shape = Image.new("L", (n, n), 0)
    draw = ImageDraw.Draw(shape)
    if mask == "circle":
        draw.ellipse((0, 0, n - 1, n - 1), fill=255)
    else:
        draw.rounded_rectangle((0, 0, n - 1, n - 1), radius=int(n * .23), fill=255)
    base.paste(tile, (0, 0), shape)
    return base.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)

# Legacy densities: backgrounds take precedence
for density, px in {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192}.items():
    for suffix, mask in (
        ("ic_launcher", "rounded"),
        ("ic_launcher_round", "circle")):
        out = RES / f"mipmap-{density}/{suffix}.png"
        out.parent.mkdir(parents=True, exist_ok=True)
        icon(px, mask, "light").save(out)

# Text-saving proof
EVIDENCE.mkdir(parents=True, exist_ok=True)
source_mark = Image.open("/tmp/b-light-1024.png").convert("RGB")
source_mark.save(EVIDENCE / "b-light-1024.png")

for size in (32, 48):
    for mask in ("circle", "rounded"):
        for surround in ("light", "dark"):
            for theme in ("color", "monochrome"):
                icon(size, mask, surround, theme == "monochrome").save(
                    EVIDENCE / f"{size}-{mask}-{surround}-{theme}.png")

# Hashing for review correctness checks
checks = {}
for file in sorted([*RES.glob("drawable/ic_auto_*.xml"), *RES.glob("mipmap-*/ic_launcher*"), *EVIDENCE.glob("*.png")]):
    checks[str(file.relative_to(AUTO))] = hashlib.sha256(file.read_bytes()).hexdigest()
(EVIDENCE / "concept_b_hashes.json").write_text(json.dumps(checks, indent=2) + "\n")
print("Rendered", len(checks), "hashed launcher/evidence files")