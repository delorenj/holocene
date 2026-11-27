#!/usr/bin/env python3
"""One bounded Ideogram generation; vault key lives only in process memory."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent
REF = "op://DeLoSecrets/r3jnlwhfqahfb637kfpy6l2cvi/zt4dezlcyslvz5lauluiqbyu3u"
PROMPT = ("Original flat vector-style app icon study for Holocene Auto. One centered abstract "
          "architectural H monogram built from two broad paired angular pillars and a generous "
          "central aperture, optical bilateral symmetry, substantial geometric weight, no parent "
          "logo geometry. Deep wine #681f34 mark on flat cream #f1f0eb background. Essential "
          "shape inside central sixty percent of a square canvas with generous empty margin. "
          "Crisp clean edges, high contrast, strong silhouette at 32 pixels. No lettering, no words, "
          "no micro-details, no gradients, no texture, no border, no shadow, no microphone, robot, "
          "car or wheel. Single square icon, not an icon grid or device mockup.")


def main():
    key = subprocess.run(["op", "read", REF], capture_output=True, check=True, text=True).stdout.strip()
    if not key:
        raise RuntimeError("vault returned empty key")
    # Multipart values contain no credential; key is never inserted into argv or disk.
    boundary = "holocene-auto-icon-boundary"
    fields = {"prompt": PROMPT, "aspect_ratio": "1x1", "rendering_speed": "TURBO",
              "style_type": "DESIGN", "magic_prompt": "OFF", "num_images": "1"}
    body = b"".join(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode()
        for name, value in fields.items()
    ) + f"--{boundary}--\r\n".encode()
    req = urllib.request.Request("https://api.ideogram.ai/v1/ideogram-v3/generate", data=body,
                                 headers={"Api-Key": key, "Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urllib.request.urlopen(req, timeout=110) as response:
            result = json.load(response)
    except urllib.error.HTTPError as exc:
        # Never dump raw provider body or request headers (could echo secrets).
        print(f"provider HTTP {exc.code}; no source image", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"provider transport failure: {type(exc).__name__}; no source image", file=sys.stderr)
        return 2
    data = result.get("data", [])
    if len(data) != 1 or not data[0].get("is_image_safe") or not data[0].get("url"):
        print("provider returned no single safe source image", file=sys.stderr)
        return 2
    with urllib.request.urlopen(data[0]["url"], timeout=60) as response:
        image = response.read(15_000_001)
    if len(image) > 15_000_000 or not image.startswith(b"\x89PNG\r\n\x1a\n"):
        print("provider image not bounded PNG", file=sys.stderr)
        return 2
    source = ROOT / "ideogram-original.png"
    source.write_bytes(image)
    receipt = {"provider": "Ideogram", "model": "ideogram-v3", "endpoint": "POST /v1/ideogram-v3/generate",
               "prompt": PROMPT, "parameters": fields, "created": str(result.get("created", "")),
               "seed": data[0].get("seed"), "resolution": data[0].get("resolution"),
               "style_type": data[0].get("style_type"), "safe": data[0].get("is_image_safe"),
               "returned_prompt": data[0].get("prompt"), "source_sha256": hashlib.sha256(image).hexdigest(),
               "source_bytes": len(image), "source_file": source.name,
               "source_host": urllib.parse.urlparse(data[0]["url"]).hostname}
    (ROOT / "provider-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print("Generated and saved one original Ideogram image; SHA-256:", receipt["source_sha256"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.CalledProcessError:
        print("vault key resolution failed; no credential printed", file=sys.stderr)
        sys.exit(2)
