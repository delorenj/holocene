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
]


def main():
    if len(sys.argv) != 1:
        raise SystemExit('usage: python3 services/inbox-watcher/run-private-gate.py')
    if not os.environ.get('TMPDIR'):
        raise SystemExit('TMPDIR must name a private scratch directory')
    scratch = Path(tempfile.mkdtemp(prefix='holoc-watcher-gate-', dir=os.environ['TMPDIR']))
    for name in ('home', 'config', 'state', 'cache', 'tmp', 'external/hermes', 'external/vox'):
        (scratch / name).mkdir(parents=True, exist_ok=True)
    # Snapshot only tracked candidate content; never expose ignored runtime/config or
    # the worktree's .git pointer. Overlay tracked edits for pre-commit runs.
    snapshot = scratch / 'candidate'
    snapshot.mkdir()
    archive = subprocess.check_output(['git', '-C', str(ROOT), 'archive', 'HEAD'])
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        tar.extractall(snapshot, filter='data')
    tracked = subprocess.check_output(['git', '-C', str(ROOT), 'ls-files', '-z']).split(b'\0')
    for item in filter(None, tracked):
        rel = os.fsdecode(item)
        source, dest = ROOT / rel, snapshot / rel
        if source.is_file() and not source.is_symlink():
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(source.read_bytes())
            dest.chmod(source.stat().st_mode & 0o777)
        elif not source.exists() and not source.is_symlink():
            dest.unlink(missing_ok=True)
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
        '--setenv', 'HOLOC_TEST_NO_NETWORK', '1',
    ]
    print('probe:', ' '.join(cmd + ['/usr/bin/python3', '-B', 'services/inbox-watcher/private-gate-probe.py']), flush=True)
    probe = subprocess.call(cmd + ['/usr/bin/python3', '-B', 'services/inbox-watcher/private-gate-probe.py'])
    if probe:
        return probe
    cmd += ['/usr/bin/python3', '-B', '-m', 'unittest', 'discover', '-v', '-s', 'services/inbox-watcher', '-p', 'test_*.py']
    print('running:', ' '.join(cmd), flush=True)
    return subprocess.call(cmd)


if __name__ == '__main__':
    sys.exit(main())
