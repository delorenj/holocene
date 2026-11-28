#!/usr/bin/env bash
# HOLOC-70: run Holocene's Bloodbank contract test against Bloodbank's origin/main (or BLOODBANK_REF), in a throwaway
# tree so the shared checkout is never touched. Nothing publishes.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
repo="${BLOODBANK_REPO:-$root/../bloodbank}"
ref="${BLOODBANK_REF:-origin/main}"
tree="$(mktemp -d)"; trap 'rm -rf "$tree"' EXIT
git -C "$repo" fetch -q origin
git -C "$repo" archive "$ref" | tar -x -C "$tree"
echo "[contract] bloodbank $(git -C "$repo" rev-parse --short "$ref") in $tree"
cd "$root/apps/api"
BLOODBANK_SRC="$tree" node --import tsx --test src/review-bloodbank.contract.test.ts
