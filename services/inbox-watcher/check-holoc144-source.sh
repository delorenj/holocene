#!/bin/sh
# Source-only handoff: private producer journals, fake audio bytes/backend, no live service.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root"
logs=${HOLOC144_LOG_DIR:-"$HOME/.hermes/profiles/holocene-pm/cache/scratch"}
mkdir -p "$logs"
run() {
    name=$1
    shift
    if "$@" > "$logs/holoc144-$name.log" 2>&1; then result=0; else result=$?; fi
    printf '%s\n' "$result" > "$logs/holoc144-$name.exit"
    cat "$logs/holoc144-$name.log"
    printf '\n%s exit=%s\n' "$name" "$result"
    return "$result"
}
status=0
run watcher bwrap --unshare-user --unshare-net --die-with-parent \
    --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin \
    --ro-bind "$root/services/inbox-watcher" /src --tmpfs /scratch --proc /proc --dev /dev \
    --chdir /src --clearenv --setenv PATH /usr/bin:/bin --setenv HOME /scratch \
    --setenv XDG_CONFIG_HOME /scratch --setenv TMPDIR /scratch \
    /usr/bin/python3 -B -m unittest test_wingman_summary test_withdrawal_authority \
    test_withdrawal_transport test_withdrawal_review_repairs test_withdrawal_announcement \
    test_withdrawal_mc test_withdrawal_composition \
    test_holoc120_watcher.ChunkIntegration.test_full_reply_public_speak_uses_authority \
    test_holoc120_watcher.ChunkIntegration.test_public_cancel_during_blocked_full_reply \
    test_holoc120_watcher.ChunkIntegration.test_actual_chunk_records_raw_and_list || status=1
run typechecks sh -c 'pnpm --filter @holocene/api typecheck && pnpm --filter @holocene/web typecheck' || status=1
run native sh -c 'cd "$1/apps/auto" && ANDROID_HOME=/home/delorenj/Android/Sdk heavy ./gradlew :app:testDebugUnitTest --offline --no-daemon --max-workers=4 --rerun-tasks --console=plain' sh "$root" || status=1
exit "$status"
