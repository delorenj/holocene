#!/usr/bin/env python3
"""Run the entire watcher unittest discovery in a private namespace.

Only the listed Git blobs are exported from sibling source repositories. No live
configuration or host HOME is visible to the tests. See WATCHER-GATE.md.
"""
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import io
import hashlib
import fcntl
import json
import shutil
from collections import Counter

ROOT = Path(__file__).resolve().parents[2]
HOME = Path.home()
# Pins are temporary reproducibility inputs for HOLOC-118, not runtime dependencies.
BLOBS = [
    (HOME / '.config/zshyzsh', '783cbde230753fdaaf3cd31fcd71bfcfd7d4786d', 'bin/op-router', 'home/.config/zshyzsh/bin/op-router'),
    (HOME / '.config/zshyzsh', '783cbde230753fdaaf3cd31fcd71bfcfd7d4786d', 'bin/op-cache', 'home/.config/zshyzsh/bin/op-cache'),
    (HOME / '.agents', 'cda532dc8ae9d9921314efd253377afd1daeaf5c', 'tools/jev-clairic/bin/jev_session_digest.py', 'home/.agents/tools/jev-clairic/bin/jev_session_digest.py'),
    (HOME / '.hermes/hermes-agent', '345e3113d2f4662a4bdd717bbb3bd8decd342563', 'gateway/platforms/base_auto_tts.py', 'external/hermes/gateway/platforms/base_auto_tts.py'),
    (HOME / '.hermes/hermes-agent', '345e3113d2f4662a4bdd717bbb3bd8decd342563', 'speech/synthesis/plugins.py', 'external/hermes/speech/synthesis/plugins.py'),
    (HOME / 'code/voxxy', '60cb2ffc322a9a4aab7aa2cc8411376f6a15fb88', 'plugins/tts/vox/__init__.py', 'external/vox/__init__.py'),
    *[(HOME / 'code/skillex/all-skills', 'b4089f2156a3cb0e837e7b4e0dc989c86fa61917', path, 'home/code/skillex/all-skills/' + path)
      for path in ('car-set-voice/SKILL.md', 'car-set-voice/tool.json', 'car-set-voice/scripts/set_voice.py', 'car-set-model/SKILL.md', 'car-set-model/tool.json', 'car-set-model/scripts/set_model.py')],
    # Unpinned: test_text_memos must match the bus contract as it stands today.
    *[(HOME / 'code/33GOD/bloodbank', 'origin/main', path, 'home/code/33GOD/bloodbank/' + path)
      for path in (f'schemas/bloodbank/audio/memo.{action}.json' for action in ('received', 'transcribed', 'dispatched'))],
]


def main():
    if len(sys.argv) != 1:
        raise SystemExit('usage: python3 services/inbox-watcher/run-private-gate.py')
    if not os.environ.get('TMPDIR'):
        raise SystemExit('TMPDIR must name a private scratch directory')
    if '/batch.slice/' in Path('/proc/self/cgroup').read_text():
        raise SystemExit('run this orchestrator outside heavy; it invokes heavy for bulk')
    heavy = shutil.which('heavy')
    if not heavy:
        raise SystemExit('heavy is required for bulk phase')
    common_dir = Path(subprocess.check_output(
        ['git', '-C', str(ROOT), 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        text=True).strip()).resolve()
    lock = open(common_dir / 'holoc-watcher-private-gate.lock', 'a+')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit('another private watcher gate owns the repository lock')
    scratch = Path(tempfile.mkdtemp(prefix='holoc-watcher-gate-', dir=os.environ['TMPDIR']))
    for name in ('home', 'config', 'state', 'cache', 'tmp', 'external/hermes', 'external/vox'):
        (scratch / name).mkdir(parents=True, exist_ok=True)
    # HEAD must name the candidate; never silently overlay dirty tracked files.
    if subprocess.call(['git', '-C', str(ROOT), 'diff', '--quiet', 'HEAD', '--']) != 0:
        raise SystemExit('tracked candidate differs from HEAD; commit it before running')
    snapshot = scratch / 'candidate'
    snapshot.mkdir()
    archive = subprocess.check_output(['git', '-C', str(ROOT), 'archive', 'HEAD'])
    print(f'candidate HEAD={subprocess.check_output(["git", "-C", str(ROOT), "rev-parse", "HEAD"], text=True).strip()} archive-sha256={hashlib.sha256(archive).hexdigest()}', flush=True)
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        tar.extractall(snapshot, filter='data')
    for repo, revision, path, destination in BLOBS:
        output = scratch / destination
        output.parent.mkdir(parents=True, exist_ok=True)
        # git show reads exactly a committed blob, not an arbitrary dirty checkout.
        blob = subprocess.check_output(['git', '-C', str(repo), 'show', f'{revision}:{path}'])
        output.write_bytes(blob)
        if path.endswith(('.py', 'op-router')):
            output.chmod(0o755)
        print(f'export {repo} {revision}:{path} sha256={hashlib.sha256(blob).hexdigest()} -> {destination}', flush=True)
    print(f'scratch={scratch}', flush=True)
    cmd = [
        'bwrap', '--unshare-user', '--unshare-net', '--unshare-pid', '--die-with-parent',
        '--ro-bind', '/usr', '/usr', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64',
        '--proc', '/proc', '--dev', '/dev', '--ro-bind', str(snapshot), '/repo',
        '--dir', '/scratch',
        *[part for name in ('home', 'config', 'state', 'cache', 'tmp')
          for part in ('--bind', str(scratch / name), '/scratch/' + name)],
        '--dir', '/home/delorenj/.hermes',
        '--ro-bind', str(scratch / 'external/hermes'), '/home/delorenj/.hermes/hermes-agent',
        '--ro-bind', str(scratch / 'external/vox'), '/home/delorenj/.hermes/plugins/vox',
        '--chdir', '/repo', '--clearenv', '--setenv', 'HOME', '/scratch/home',
        '--setenv', 'XDG_CONFIG_HOME', '/scratch/config', '--setenv', 'XDG_STATE_HOME', '/scratch/state',
        '--setenv', 'XDG_CACHE_HOME', '/scratch/cache', '--setenv', 'TMPDIR', '/scratch/tmp',
        '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'MEMO_VOX_VOICE', 'rick',
        '--setenv', 'PYTHONPATH', '/repo/services/inbox-watcher',
        '--setenv', 'HOLOC_TEST_NO_NETWORK', '1', '--setenv', 'HOLOC_PRIVATE_LOOPBACK', '1',
    ]
    print('probe:', ' '.join(cmd + ['/usr/bin/python3', '-B', 'services/inbox-watcher/private-gate-probe.py']), flush=True)
    probe = subprocess.call(cmd + ['/usr/bin/python3', '-B', 'services/inbox-watcher/private-gate-probe.py'])
    if probe:
        return probe
    python = ['/usr/bin/python3', '-B', 'services/inbox-watcher/private-gate-discovery.py']
    # The short fixed manifest runs without batch deprioritization; the complete
    # remaining discovery MUST run under heavy. Both use identical bwrap mounts.
    print('running latency phase (ordinary scheduling; hard limit 55s)', flush=True)
    try:
        latency_status = subprocess.run(cmd + python + ['latency'], timeout=55).returncode
    except subprocess.TimeoutExpired:
        print('latency phase exceeded 55s; bwrap terminated', flush=True)
        return 1
    if not (scratch / 'state/watcher-manifest.json').exists():
        print(f'latency phase could not establish manifest: exit={latency_status}', flush=True)
        return 1
    print('running bulk phase through heavy', flush=True)
    bulk_status = subprocess.call([heavy] + cmd + python + ['bulk'])
    try:
        state = scratch / 'state'
        manifest = json.loads((state / 'watcher-manifest.json').read_text())
        receipts = [json.loads((state / f'watcher-{part}-receipt.json').read_text()) for part in ('latency', 'bulk')]
        actual = [test for receipt in receipts for test in receipt['executed']]
        exact = (Counter(actual) == Counter(manifest['discovered'])
                 and len(actual) == len(manifest['discovered'])
                 and all(receipt['exact'] for receipt in receipts))
        skips = [skip for receipt in receipts for skip in receipt['skips']]
        allowed_skips = {'test_inbox_watcher.Pipeline.test_17_pad_tiles_are_all_routable'}
        unexpected = [skip for skip in skips if skip['id'] not in allowed_skips]
        print('combined:', json.dumps({'discovered': len(manifest['discovered']), 'run': len(actual),
              'failures': sum(r['failures'] for r in receipts), 'errors': sum(r['errors'] for r in receipts),
              'skips': skips, 'unexpected_skips': unexpected,
              'expected_failures': sum(r['expected_failures'] for r in receipts),
              'unexpected_successes': sum(r['unexpected_successes'] for r in receipts),
              'exact_partition': exact, 'latency_exit': latency_status, 'bulk_exit': bulk_status}), flush=True)
        return int(bool(latency_status or bulk_status or not exact or unexpected))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f'combined receipt invalid: {type(exc).__name__}: {exc}; latency_exit={latency_status} bulk_exit={bulk_status}', flush=True)
        return 1


if __name__ == '__main__':
    sys.exit(main())
