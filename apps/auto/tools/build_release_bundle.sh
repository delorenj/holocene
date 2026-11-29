#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' 'Retired: Holocene Auto versions ship only through mobile-deploy-hub.' 'From the repository root: mise run deploy (dry run), then mise run deploy --dry-run false.' 'For a build-only signed APK, use mise run auto:hub-apk. No Play/AAB path is adopted.' >&2
exit 2
