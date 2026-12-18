#!/usr/bin/env bash
# No host HOME, live services or network. Keep scratch to inspect failures.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
: "${TMPDIR:?set TMPDIR to authorized private scratch}"
node_root=${NODE_ROOT:-/home/delorenj/.local/share/mise/installs/node/26.5.0}
scratch=$(mktemp -d "$TMPDIR/holoc119-composed.XXXXXX")
mkdir -p "$scratch"/{home,config,state,cache,tmp}
bwrap --unshare-user --unshare-net --die-with-parent --clearenv \
  --ro-bind /usr /usr --symlink usr/bin /bin --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --proc /proc --dev /dev --ro-bind "$root" /repo --ro-bind "$node_root" /node \
  --bind "$scratch" /scratch --chdir /repo --setenv HOME /scratch/home \
  --setenv XDG_CONFIG_HOME /scratch/config --setenv XDG_STATE_HOME /scratch/state \
  --setenv XDG_CACHE_HOME /scratch/cache --setenv TMPDIR /scratch/tmp --setenv PATH /usr/bin:/bin \
  /usr/bin/python3 -B docs/audio-withdrawal/test_authority_proxy_integration.py -v
