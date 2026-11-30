#!/usr/bin/env bash
# versioning.sh — read-only web/workspace version reader (HOLOC-85).
#
# Holocene Auto versions move only through mobile-deploy-hub (`mise run deploy`;
# its hook is apps/auto/tools/hub-version.mjs). The web/workspace version in
# package.json is edited in source and ships with a main push. This script only
# reads: it has no write, bump, set or sync path and never creates git tags.
# It started as the mise-versioning skill's engine; do not reinstall that
# skill here (pjangler parity already skips mobile-deploy-hub apps).
#
# Canonical version = the HIGHEST semver across every file in the manifest.
#
# Usage:
#   versioning.sh current              Print canonical version as vX.Y.Z
#   versioning.sh check                Exit 0 if all files in parity, else list drift
#   versioning.sh files                List the manifest
#
# Manifest: .mise/version-files.conf  — lines of "<type> <path>".
#   types: json toml cargo csproj gradle plain (no gittag: the hub owns release tags)
# `current` always prints with the leading "v".

set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
MANIFEST="${VERSION_FILES_CONF:-$REPO_ROOT/.mise/version-files.conf}"

die() { printf 'versioning: %s\n' "$1" >&2; exit 1; }

# Friendly display path for a manifest entry.
rel() {  # $1=type $2=abspath
  local p="${2#"$REPO_ROOT"/}"; printf '%s' "${p:-$2}"
}

# ---- semver helpers ---------------------------------------------------------

# Strip a leading v/V and surrounding whitespace; validate X.Y.Z.
normalize() {
  local v="${1#[vV]}"
  v="$(printf '%s' "$v" | tr -d '[:space:]')"
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  printf '%s' "$v"
}

# Return 0 if $1 > $2 (strict), comparing X.Y.Z numerically.
semver_gt() {
  IFS=. read -r a1 a2 a3 <<<"$1"
  IFS=. read -r b1 b2 b3 <<<"$2"
  ((a1 != b1)) && { ((a1 > b1)); return; }
  ((a2 != b2)) && { ((a2 > b2)); return; }
  ((a3 > b3))
}

# ---- manifest ---------------------------------------------------------------

[[ -f "$MANIFEST" ]] || die "manifest not found: $MANIFEST"

# Emits "type<TAB>abspath" per manifest line, skipping blanks/comments.
manifest_entries() {
  while read -r type path _rest; do
    [[ -z "${type:-}" || "$type" == \#* ]] && continue
    case "$path" in
      /*) : ;;
      .|"") path="$REPO_ROOT" ;;
      *) path="$REPO_ROOT/$path" ;;
    esac
    printf '%s\t%s\n' "$type" "$path"
  done <"$MANIFEST"
}

# ---- per-type read -----------------------------------------------------------

read_version() {  # $1=type $2=path -> bare X.Y.Z on stdout, or nothing
  local type="$1" path="$2" raw=""
  case "$type" in
    json)
      [[ -f "$path" ]] || return 0
      raw="$(jq -r '.version // empty' "$path" 2>/dev/null || true)" ;;
    toml|cargo)
      [[ -f "$path" ]] || return 0
      raw="$(grep -m1 -E '^version[[:space:]]*=' "$path" 2>/dev/null \
             | sed -E 's/^version[[:space:]]*=[[:space:]]*["'\'']?([^"'\'' ]+).*/\1/' || true)" ;;
    csproj)
      [[ -f "$path" ]] || return 0
      raw="$(grep -m1 -oE '<Version>[^<]+</Version>' "$path" 2>/dev/null \
             | sed -E 's#</?Version>##g' || true)" ;;
    gradle)
      [[ -f "$path" ]] || return 0
      raw="$(grep -m1 -E '^[[:space:]]*version[[:space:]]*[=]?[[:space:]]*["'\'']' "$path" 2>/dev/null \
             | sed -E 's/.*["'\'']([0-9]+\.[0-9]+\.[0-9]+)["'\''].*/\1/' || true)" ;;
    plain)
      [[ -f "$path" ]] || return 0
      raw="$(head -n1 "$path" 2>/dev/null || true)" ;;
    gittag)
      die "gittag is not supported: mobile-deploy-hub owns this repo's release tags" ;;
    *) die "unknown manifest type: $type" ;;
  esac
  [[ -z "$raw" ]] && return 0
  normalize "$raw" 2>/dev/null || return 0
}

# ---- canonical resolution ----------------------------------------------------

canonical() {  # highest version across the manifest -> bare X.Y.Z (empty if none)
  local best="" v
  while IFS=$'\t' read -r type path; do
    v="$(read_version "$type" "$path")" || true
    [[ -z "$v" ]] && continue
    if [[ -z "$best" ]] || semver_gt "$v" "$best"; then best="$v"; fi
  done < <(manifest_entries)
  printf '%s' "$best"
}

# ---- commands ----------------------------------------------------------------

cmd_current() {
  local v; v="$(canonical)"
  printf 'v%s\n' "${v:-0.0.0}"
}

cmd_check() {
  local canon drift=0 v type path; canon="$(canonical)"
  [[ -z "$canon" ]] && { echo "versioning: no version found in any manifest file" >&2; return 0; }
  while IFS=$'\t' read -r type path; do
    v="$(read_version "$type" "$path")" || true
    [[ -z "$v" ]] && continue
    if [[ "$v" != "$canon" ]]; then
      printf 'DRIFT  %-7s %s = v%s (canonical v%s)\n' "$type" "$(rel "$type" "$path")" "$v" "$canon" >&2
      drift=1
    fi
  done < <(manifest_entries)
  if ((drift)); then echo "versioning: files out of parity; edit them in source to agree" >&2; return 1; fi
  printf 'versioning: all files in parity at v%s\n' "$canon"
}

cmd_files() {
  while IFS=$'\t' read -r type path; do
    printf '%s\t%s\n' "$type" "$(rel "$type" "$path")"
  done < <(manifest_entries)
}

main() {
  local cmd="${1:-current}"; shift || true
  case "$cmd" in
    current|cur) cmd_current ;;
    check)       cmd_check ;;
    files)       cmd_files ;;
    *) die "unknown or retired command: $cmd (read-only: current|check|files; Auto versions move only through mobile-deploy-hub)" ;;
  esac
}

main "$@"
