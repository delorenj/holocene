"""Generation admission for audio-bearing proxy events. No production transport is installed.

The injected source supplies authenticated, complete earshot-withdrawal.v1 bytes
for one independently bound route/enrollment. A replay never acquires an identity
by looking up a bare key. This adapter does not issue withdrawal receipts.
"""
import json
import re
import threading
from datetime import datetime

_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")
_CHANNEL = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}\Z")
_SHA = re.compile(r"[a-f0-9]{64}\Z")


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate name")
        result[key] = value
    return result


def _identity(item):
    channel, key, generation = item['channel'], item['key'], item['generation']
    if not (isinstance(channel, str) and _CHANNEL.fullmatch(channel)
            and isinstance(generation, str) and _ID.fullmatch(generation)
            and isinstance(key, str) and len(key) <= 512 and key.startswith(channel + '/')
            and all(33 <= ord(c) <= 126 for c in key)
            and all(part not in ('', '.', '..') for part in key.split('/'))):
        raise ValueError('identity')
    return channel, key, generation


class Admission:
    def __init__(self, route, enrollment, source):
        if not (isinstance(route, str) and _ID.fullmatch(route) and
                isinstance(enrollment, str) and _ID.fullmatch(enrollment)):
            raise ValueError('scope')
        self.route, self.enrollment, self.source = route, enrollment, source
        self.lock = threading.Lock()
        self.revision, self.wire = -1, None
        self.active, self.known, self.retired, self.requests = {}, {}, set(), {}

    def permits(self, bindings):
        """Fresh read for every delivery. Fail closed on invalid, absent or stale snapshots."""
        with self.lock:
            try:
                raw = self.source()
                if not isinstance(raw, bytes) or not 0 < len(raw) <= 1024 * 1024:
                    return False
                obj = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique,
                                 parse_constant=lambda _: (_ for _ in ()).throw(ValueError('constant')))
                if not isinstance(obj, dict) or set(obj) != {'version', 'route_id', 'enrollment_id', 'revision', 'active', 'withdrawals'}:
                    return False
                revision = obj['revision']
                if (obj['version'] != 'earshot-withdrawal.v1' or obj['route_id'] != self.route or
                    obj['enrollment_id'] != self.enrollment or type(revision) is not int or
                    not 0 <= revision <= 9007199254740991 or revision < self.revision or
                    revision == self.revision and raw != self.wire):
                    return False
                if not isinstance(obj['active'], list) or not isinstance(obj['withdrawals'], list) or max(len(obj['active']), len(obj['withdrawals'])) > 10000:
                    return False
                active, keys, requests = {}, set(), dict(self.requests)
                for item in obj['active']:
                    if not isinstance(item, dict) or set(item) != {'channel', 'key', 'generation', 'sha256', 'size', 'published_at'}:
                        raise ValueError('active')
                    channel, key, gen = _identity(item)
                    size, sha, published = item['size'], item['sha256'], item['published_at']
                    if type(size) is not int or not 0 <= size <= 50 * 1024 * 1024 or not isinstance(sha, str) or not _SHA.fullmatch(sha):
                        raise ValueError('content')
                    if not isinstance(published, str) or not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z', published):
                        raise ValueError('published')
                    datetime.fromisoformat(published.replace('Z', '+00:00'))
                    if gen in active or (channel, key) in keys:
                        raise ValueError('duplicate')
                    active[gen] = item
                    keys.add((channel, key))
                retired, known = self.retired | (self.active.keys() - active.keys()), dict(self.known)
                seen = set()
                for item in obj['withdrawals']:
                    if not isinstance(item, dict) or set(item) != {'request_id', 'channel', 'key', 'generation'}:
                        raise ValueError('withdrawal')
                    channel, key, gen = _identity(item)
                    request = item['request_id']
                    if not isinstance(request, str) or not _ID.fullmatch(request) or request in seen or gen in active:
                        raise ValueError('request')
                    if request in requests and requests[request] != item:
                        raise ValueError('request rebound')
                    if gen in known and (known[gen]['channel'], known[gen]['key']) != (channel, key):
                        raise ValueError('generation rebound')
                    seen.add(request); requests[request] = item; retired.add(gen)
                    known.setdefault(gen, item)
                for gen, item in active.items():
                    if gen in retired or gen in known and known[gen] != item:
                        raise ValueError('generation rebound')
                    known[gen] = item
                self.active, self.known, self.retired, self.requests = active, known, retired, requests
                self.revision, self.wire = revision, raw
                return bool(bindings) and all(isinstance(gen, str) and gen in active and active[gen]['key'] == key
                                              for key, gen in bindings)
            except Exception:
                return False
