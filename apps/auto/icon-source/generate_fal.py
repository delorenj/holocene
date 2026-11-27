#!/usr/bin/env python3
"""One fallback image generation through fal, without exposing vault credentials."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

from generate import PROMPT

ROOT = Path(__file__).resolve().parent
REF = "op://DeLoSecrets/vdjnvpthqcqwsareu4zvj4dugq/kilzpyvyjvrpaxuybxgdagpxsq"
FIELDS = {"prompt": PROMPT, "image_size": "square", "num_images": 1,
          "output_format": "png", "num_inference_steps": 4, "enable_safety_checker": True}


def main():
    key = subprocess.run(["op", "read", REF], capture_output=True, check=True, text=True).stdout.strip()
    if not key:
        raise RuntimeError("vault returned empty key")
    req = urllib.request.Request("https://fal.run/fal-ai/flux/schnell",
                                 data=json.dumps(FIELDS).encode(),
                                 headers={"Authorization": "Key " + key, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=140) as response:
            result = json.load(response)
    except urllib.error.HTTPError as exc:
        print(f"fal HTTP {exc.code}; no source image", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"fal transport failure: {type(exc).__name__}; no source image", file=sys.stderr)
        return 2
    images = result.get("images", [])
    if len(images) != 1 or not images[0].get("url"):
        print("fal returned no single source image", file=sys.stderr)
        return 2
    with urllib.request.urlopen(images[0]["url"], timeout=60) as response:
        image = response.read(15_000_001)
    if len(image) > 15_000_000 or not image.startswith(b"\x89PNG\r\n\x1a\n"):
        print("fal image not bounded PNG", file=sys.stderr)
        return 2
    source = ROOT / "fal-original.png"
    source.write_bytes(image)
    receipt = {"provider": "fal", "model": "fal-ai/flux/schnell", "endpoint": "POST /fal-ai/flux/schnell",
               "prompt": PROMPT, "parameters": FIELDS, "seed": result.get("seed"),
               "returned_prompt": result.get("prompt"), "source_sha256": hashlib.sha256(image).hexdigest(),
               "source_bytes": len(image), "source_file": source.name,
               "source_host": urllib.parse.urlparse(images[0]["url"]).hostname,
               "prior_attempt": "Ideogram ideogram-v3 HTTP 402; no image (response body not retained)"}
    (ROOT / "provider-receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print("Generated and saved one fal image; SHA-256:", receipt["source_sha256"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.CalledProcessError:
        print("vault key resolution failed; no credential printed", file=sys.stderr)
        sys.exit(2)
