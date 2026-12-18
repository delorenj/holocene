"""Private producer-wire fixture; no live registry, store, network or inventory.

Executed only by the JVM source test. Two modes:

* no arguments: print three base64 lines (active snapshot, withdrawn snapshot, receipt echo). The producer
  accepts the synthetic receipt; that alone is not evidence that any native output was released.
* ``--serve <token>``: a live producer session over stdin/stdout JSON lines. The JVM test bridges the app's
  real HTTP transport into ``http`` (the REAL adapter), and drives the producer side with ``publish`` and
  ``withdraw`` (``inventory`` is the operator's complete-inventory step). A same-key republish is refused by
  the real authority until the app's receipt was committed, so the session proves what a receipt unlocks. Nothing here touches a live registry or network.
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


def serve(token):
    with tempfile.TemporaryDirectory(prefix='native-producer-session-') as tmp:
        root = Path(tmp)
        authority = Authority.initialize(root / 'authority.db')
        authority.add_route('car', kind='car')
        authority.add_enrollment('car', 'device', 'installation', credential='credential')
        adapter = Adapter(authority, root / 'registry', 'car', 'device',
                          authorizer=lambda path, header, reader: Principal('installation', 'credential') if header == token else None)
        coordinator = Coordinator(authority, root, Store())
        b64 = lambda raw: base64.b64encode(raw).decode('ascii')
        for line in sys.stdin:
            command = json.loads(line)
            op = command['op']
            try:
                if op == 'http':
                    code, body = adapter.handle(command['method'], command['auth'], base64.b64decode(command['body']))
                    reply = dict(code=code, body=b64(body))
                elif op == 'publish':
                    reply = dict(generation=coordinator.publish('car', command['channel'], command['key'], base64.b64decode(command['audio'])))
                elif op == 'withdraw':
                    reply = dict(request_id=authority.withdraw('car', command['channel'], command['key'], command['generation']))
                elif op == 'inventory':
                    # The producer operator's own step: the route's object inventory is complete. Same-key reuse
                    # additionally needs the receipt below, which is what the JVM tests isolate.
                    authority.set_inventory_complete('car', bool(command.get('complete', True)))
                    reply = dict(ok='inventory')
                elif op == 'quit':
                    print(json.dumps(dict(ok='bye')), flush=True)
                    return
                else:
                    reply = dict(error='unknown op')
            except Exception as error:  # the producer refusing is an answer, not a crash
                reply = dict(error=type(error).__name__ + ': ' + str(error))
            print(json.dumps(reply), flush=True)


if len(sys.argv) == 3 and sys.argv[1] == '--serve':
    serve(sys.argv[2])
    sys.exit(0)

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
