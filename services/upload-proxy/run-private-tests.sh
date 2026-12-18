#!/usr/bin/env bash
# Read-only candidate and selected authoritative NON-secret source; no host HOME.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch"/{home,config,state,cache,tmp}
extra=()
bb=/home/delorenj/code/33GOD/bloodbank
for source in "$bb/services/agent-hooks/core" "$bb/schemas" /home/delorenj/code/earshot/.worktrees/ears-12-route-diagnostics/host/earshot.py; do
    if [[ -e "$source" ]]; then extra+=(--ro-bind "$source" "$source"); fi
done
exec_args=("$@")
if [[ $# = 0 ]]; then exec_args=(-m unittest discover -s services/upload-proxy -p 'test_*.py'); fi
bwrap --unshare-user --unshare-net --die-with-parent \
    --ro-bind /usr /usr --symlink usr/bin /bin --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
    --proc /proc --dev /dev --ro-bind "$root" /repo --bind "$scratch" /scratch \
    "${extra[@]}" --chdir /repo --clearenv --setenv HOME /scratch/home \
    --setenv XDG_CONFIG_HOME /scratch/config --setenv XDG_STATE_HOME /scratch/state \
    --setenv XDG_CACHE_HOME /scratch/cache --setenv TMPDIR /scratch/tmp \
    --setenv BLOODBANK_SCHEMAS_DIR "$bb/schemas" \
    --setenv PATH /usr/bin:/bin --setenv PYTHONPATH /repo/services/upload-proxy \
    /usr/bin/python3 -B "${exec_args[@]}"
