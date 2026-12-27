#!/usr/bin/env bash
# Production Agent Pad build. nginx serves apps/agent-pad/dist, so this IS the deploy.
#
# The served bundle must be reproducible from committed inputs: a review builds the
# candidate with `npm ci` from package-lock.json, and the bytes it approved are only
# the bytes we serve if this build uses the same toolchain. node_modules that drifted
# from the lock (an `npm update`/`npm install` that never reached the lockfile) gave a
# different bundle for identical source in HOLOC-90 and HOLOC-94, so reinstall from the
# lock whenever the installed tree does not match it exactly.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../agent-pad"

in_sync() {
  [[ -f node_modules/.package-lock.json ]] || return 1
  node -e '
    const lock = require("./package-lock.json").packages;
    const got = require("./node_modules/.package-lock.json").packages;
    const drift = Object.entries(got).filter(([k, v]) => k && lock[k]?.version !== v.version);
    for (const [k, v] of Object.entries(lock)) {
      if (k && !v.optional && !got[k]) drift.push([k, { version: "missing" }]);
    }
    for (const [k, v] of drift) console.error(`pad deps: ${k} installed=${v.version} lock=${lock[k]?.version}`);
    process.exit(drift.length ? 1 : 0);
  '
}

if ! in_sync; then
  echo "pad deps: node_modules does not match package-lock.json; running npm ci"
  npm ci --no-audit --no-fund
fi
# Keep content-addressed assets from prior shells: a WebView can still hold an old
# revalidated document, and rollback must not strand a previously loaded shell.
# PAD_BUILD_OUT_DIR permits an isolated proof; the default is the served directory.
npx vite build --outDir "${PAD_BUILD_OUT_DIR:-dist}" --no-emptyOutDir
echo "built Agent Pad at ${PAD_BUILD_OUT_DIR:-dist}"
