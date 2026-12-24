"""Disposable actual Summary producer snapshots for the native V2 decoder test."""
import base64
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'services' / 'inbox-watcher'))
from wingman_summary import SummaryCapture, SummaryProducer
from withdrawal_adapter import Adapter, Principal
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator

class Store:
    def __init__(self): self.objects = {}
    def canonical_namespace(self, route): return 'fixture:' + route
    def put(self, route, key, raw): self.objects[route, key] = raw
    def get(self, route, key): return self.objects[route, key]
    def list(self, route, key):
        return [dict(key=key, size=len(self.get(route, key)), last_modified='2026-12-17T00:00:00.123Z')]

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    authority = Authority.initialize(root / 'authority.db')
    authority.clock = lambda: 100
    authority.add_route('car', kind='car')
    authority.add_enrollment('car', 'device', 'installation', credential='credential')
    capture = SummaryCapture('scope', 1, 'pane-session', 'pane', '123', 'start', 'agent', 'source', 200)
    authority.summary_set_context('car', 'scope', 1, capture.binding())
    producer = SummaryProducer(Coordinator(authority, root, Store()), 'car')
    attempt = producer.prepare(capture, 'narration', 'narration', b'synthetic audio', channel='summary', key='summary/a.ogg')
    producer.publish(attempt, 'narration', b'synthetic audio', channel='summary', key='summary/a.ogg')
    adapter = Adapter(authority, root / 'registry', 'car', 'device', authorizer=lambda path, token, reader: Principal('installation', 'credential') if token == 'synthetic' else None)
    assert adapter.handle('GET', 'Bearer wrong', version='earshot-withdrawal.v2')[0] == 401
    code, active = adapter.handle('GET', 'Bearer synthetic', version='earshot-withdrawal.v2'); assert code == 200
    authority.summary_set_context('car', 'scope', 2, {**capture.binding(), 'source_revision': 'new'})
    code, withdrawn = adapter.handle('GET', 'Bearer synthetic', version='earshot-withdrawal.v2'); assert code == 200
    for value in (active, withdrawn): print(base64.b64encode(value).decode('ascii'))
