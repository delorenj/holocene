"""Source-only request adapter for withdrawal authority; not installed or exposed.

The injected authorizer must resolve the existing device registry, not a second
credential store. TLS and routing remain deployment responsibilities.
"""
import fcntl
import json
from pathlib import Path
from device_registry import authorize, read_reference

MAX_BODY = 16384


def _no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate member')
        result[key] = value
    return result


class Adapter:
    def __init__(self, authority, registry_path, route, enrollment, reader=read_reference, authorizer=authorize):
        self.authority, self.registry_path = authority, registry_path
        self.route, self.enrollment, self.reader, self.authorizer = route, enrollment, reader, authorizer

    def handle(self, method, header, body=b''):
        try:
            # The same registry lock used by registry mutation fences revocation
            # through the durable receipt commit (not across socket I/O).
            path = Path(self.registry_path)
            with open(path.with_name(path.name + '.lock'), 'a+b') as lock:
                fcntl.flock(lock, fcntl.LOCK_SH)
                return self._handle(method, header, body)
        except Exception:
            return 503, b''

    def _handle(self, method, header, body=b''):
        if not isinstance(header, str) or len(header) > 4096 or not header.startswith('Bearer '):
            return 401, b''
        try:
            device = self.authorizer(self.registry_path, header[7:], self.reader)
            if not device:
                return 401, b''
            if method == 'GET':
                if body:
                    return 400, b''
                return 200, self.authority.snapshot(self.route, self.enrollment, device)
            if method != 'POST':
                return 405, b''
            if not isinstance(body, bytes) or not 0 < len(body) <= MAX_BODY:
                return 400, b''
            receipt = json.loads(body.decode('utf-8'), object_pairs_hook=_no_duplicates,
                                 parse_constant=lambda _: (_ for _ in ()).throw(ValueError('invalid constant')))
            if not isinstance(receipt, dict) or receipt.get('route_id') != self.route or receipt.get('enrollment_id') != self.enrollment:
                return 409, b''
            echo = self.authority.receipt(device, receipt)
            return 200, json.dumps(echo, separators=(',', ':'), ensure_ascii=True).encode()
        except (ValueError, UnicodeError, json.JSONDecodeError):
            return 409, b''
        except Exception:
            return 503, b''
