"""Private producer fixture, run only in a network namespace with synthetic bytes."""
import json
import sys
from pathlib import Path
from withdrawal_authority import Authority
from withdrawal_adapter import Adapter, Principal
from withdrawal_coordinator import Coordinator

root = Path('/work')
db = root / 'authority.db'
key = 'replies/2026/12/17/a.ogg'
data = b'synthetic not audio'
stamp = '2026-12-17T12:00:00.123Z'
secret = 'synthetic-token-' + 'x' * 40

class Transport:
    def canonical_namespace(self, route): return 'https://private.invalid/bucket'
    def put(self, route, key, raw): (root / 'object').write_bytes(raw)
    def list(self, route, key): return [dict(key=key, size=len((root / 'object').read_bytes()), last_modified=stamp)]
    def get(self, route, key): return (root / 'object').read_bytes()

def publish(a):
    return Coordinator(a, root, Transport()).publish('car', 'replies', key, data)

action = sys.argv[1]
if action == 'init':
    a = Authority.initialize(db)
    a.add_route('car', kind='car')
    a.add_enrollment('car', 'player', 'install', credential='credential')
    a.set_inventory_complete('car', True)
    print(publish(a), end='')
elif action == 'withdraw':
    a = Authority(db)
    gen = sys.argv[2]
    print(a.withdraw('car', 'replies', key, gen), end='')
elif action == 'reuse':
    print(publish(Authority(db)), end='')
elif action in ('GET', 'POST'):
    a = Authority(db)
    adapter = Adapter(a, root / 'registry', 'car', 'player', authorizer=lambda _, token, reader:
        Principal('install', 'credential') if token == secret else None)
    code, raw = adapter.handle(action, sys.argv[2], sys.stdin.buffer.read())
    if code != 200:
        print('adapter status %s' % code, file=sys.stderr)
        sys.exit(1)
    sys.stdout.buffer.write(raw)
else:
    raise ValueError('unknown fixture action')
