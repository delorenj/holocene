#!/usr/bin/env python3
"""Fail closed if the private gate exposes host state or writable source mounts."""
import os
from pathlib import Path
import socket

assert os.environ == {
    'HOME': '/scratch/home', 'XDG_CONFIG_HOME': '/scratch/config',
    'XDG_STATE_HOME': '/scratch/state', 'XDG_CACHE_HOME': '/scratch/cache',
    'TMPDIR': '/scratch/tmp', 'PATH': '/usr/bin:/bin',
    'MEMO_VOX_VOICE': 'rick', 'PYTHONPATH': '/repo/services/inbox-watcher', 'HOLOC_TEST_NO_NETWORK': '1', 'HOLOC_PRIVATE_LOOPBACK': '1', 'PWD': '/repo',
    'LC_CTYPE': 'C.UTF-8',
}
assert socket.if_nameindex() == [(1, 'lo')], socket.if_nameindex()
assert not Path('/run').exists()
assert not Path('/repo/.git').exists()
assert not Path('/scratch/candidate').exists()
assert not Path('/home/delorenj/.config').exists()
assert not Path('/home/delorenj/.agents').exists()
assert not Path('/home/delorenj/.hermes/profiles').exists()
for name in ('/repo', '/home/delorenj/.hermes/hermes-agent', '/home/delorenj/.hermes/plugins/vox'):
    try:
        (Path(name) / '.gate-write-probe').write_text('no')
    except OSError:
        pass
    else:
        raise AssertionError(f'writable source mount: {name}')
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    listener.listen(1)
    with socket.create_connection(listener.getsockname(), timeout=2):
        conn, _ = listener.accept()
        conn.close()
# No interface except loopback means there is no route to host services.
print('private-gate probe: environment, mounts, read-only sources, network and private loopback OK', flush=True)
