"""Private producer-wire fixture; no live registry, store, network or inventory.

Executed only by the JVM source test. The producer accepts the synthetic receipt;
that is not evidence that any native output was released.
"""
import base64
import json
from pathlib import Path
import sys
import tempfile

source = Path(__file__).resolve().parents[3] / 'services' / 'inbox-watcher'
sys.path.insert(0, str(source))
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator
from withdrawal_adapter import Adapter, Principal


class Store:
    def __init__(self): self.objects = {}
    def canonical_namespace(self, route): return 'https://private.invalid/' + route
    def put(self, route, key, raw): self.objects[route, key] = raw
    def get(self, route, key): return self.objects[route, key]
    def list(self, route, key):
        return [dict(key=key, size=len(self.get(route, key)), last_modified='2026-12-17T00:00:00.123Z')]


with tempfile.TemporaryDirectory(prefix='native-producer-wire-') as tmp:
    root = Path(tmp)
    authority = Authority.initialize(root / 'authority.db')
    authority.add_route('car', kind='car')
    authority.add_enrollment('car', 'device', 'installation', credential='credential')
    adapter = Adapter(authority, root / 'registry', 'car', 'device',
                      authorizer=lambda path, bearer, reader: Principal('installation', 'credential') if bearer == 'synthetic' else None)
    coordinator = Coordinator(authority, root, Store())
    gen = coordinator.publish('car', 'replies', 'replies/a.ogg', b'synthetic audio')
    code, active = adapter.handle('GET', 'Bearer synthetic')
    assert code == 200
    req = authority.withdraw('car', 'replies', 'replies/a.ogg', gen)
    code, withdrawn = adapter.handle('GET', 'Bearer synthetic')
    assert code == 200
    receipt = dict(version='earshot-withdrawal.v1', route_id='car', enrollment_id='device',
                   request_id=req, channel='replies', key='replies/a.ogg', generation=gen, result='withdrawn')
    code, echo = adapter.handle('POST', 'Bearer synthetic', json.dumps(receipt).encode())
    assert code == 200 and json.loads(echo) == receipt
    assert adapter.handle('GET', 'Bearer wrong')[0] == 401
    for item in (active, withdrawn, echo): print(base64.b64encode(item).decode('ascii'))
