"""Source-only request adapter for withdrawal authority; not installed or exposed.

The injected authorizer must resolve the existing device registry, not a second
credential store. TLS and routing remain deployment responsibilities.
"""
import fcntl
import json
from dataclasses import dataclass
from pathlib import Path
import time
import uuid
from device_registry import authorize, read_reference, read_registry, REF

MAX_BODY = 16384
# Shorter than the client's 5 s call and the server's 4 s connection, so a stalled registry
# mutation costs a refused request, never a thread that outlives its socket.
LOCK_WAIT_SECONDS = 1.5


def _lock_shared(lock):
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while True:
        try:
            return fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def credential_identity(reference):
    """Immutable reference identity, NOT a hash of resolved credential bytes."""
    if not isinstance(reference, str) or not REF.fullmatch(reference):
        raise ValueError('credential reference required')
    return uuid.uuid5(uuid.NAMESPACE_URL, 'holocene:withdrawal:credential:' + reference).hex


@dataclass(frozen=True)
class Principal:
    installation: str
    credential: str


class RegistryAuthorizer:
    """Explicit epoch binding to an existing immutable registry entry.

    Adapter holds the registry's shared revocation lock through use/receipt commit.
    A replacement uses a fresh registry entry/reference, while installation may
    remain stable. This class never registers, rotates or changes any credential.
    """
    def __init__(self, registry_device, reference, *, installation=None):
        self.registry_device = registry_device
        self.installation = registry_device if installation is None else installation
        self.reference = reference
        self.credential = credential_identity(reference)

    def __call__(self, path, bearer, reader):
        if authorize(path, bearer, reader) != self.registry_device:
            return None
        item = read_registry(path)['devices'].get(self.registry_device)
        if not item or item['status'] != 'enrolled' or item['credential_ref'] != self.reference:
            return None
        return Principal(self.installation, self.credential)


def _no_duplicates(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate member')
        result[key] = value
    return result


class Adapter:
    def __init__(self, authority, registry_path, route, enrollment, reader=read_reference, *, authorizer):
        self.authority, self.registry_path = authority, registry_path
        self.route, self.enrollment, self.reader, self.authorizer = route, enrollment, reader, authorizer

    def handle(self, method, header, body=b'', *, version='earshot-withdrawal.v1'):
        try:
            # The same registry lock used by registry mutation fences revocation
            # through the durable receipt commit (not across socket I/O).
            path = Path(self.registry_path)
            with open(path.with_name(path.name + '.lock'), 'a+b') as lock:
                _lock_shared(lock)
                return self._handle(method, header, body, version=version)
        except Exception:
            return 503, b''

    def _enrollment_for(self, principal):
        return self.enrollment

    def _handle(self, method, header, body=b'', *, version='earshot-withdrawal.v1'):
        if version not in ('earshot-withdrawal.v1', 'earshot-withdrawal.v2'):
            return 406, b''
        if not isinstance(header, str) or len(header) > 4096 or not header.startswith('Bearer '):
            return 401, b''
        try:
            principal = self.authorizer(self.registry_path, header[7:], self.reader)
            if principal is None:
                return 401, b''
            if not isinstance(principal, Principal):
                raise ValueError('epoch-aware Principal required')
            enrollment = self._enrollment_for(principal)
            if enrollment is None:
                return 409, b''
            if method == 'GET':
                if body:
                    return 400, b''
                if version == 'earshot-withdrawal.v1':
                    return 200, self.authority.snapshot(self.route, enrollment, principal.credential,
                                                        installation=principal.installation)
                return 200, self.authority.snapshot(self.route, enrollment, principal.credential,
                                                    installation=principal.installation, version=version)
            if method != 'POST':
                return 405, b''
            if not isinstance(body, bytes) or not 0 < len(body) <= MAX_BODY:
                return 400, b''
            receipt = json.loads(body.decode('utf-8'), object_pairs_hook=_no_duplicates,
                                 parse_constant=lambda _: (_ for _ in ()).throw(ValueError('invalid constant')))
            if not isinstance(receipt, dict) or receipt.get('route_id') != self.route or receipt.get('enrollment_id') != enrollment:
                return 409, b''
            echo = self.authority.receipt(principal.credential, receipt, installation=principal.installation)
            return 200, json.dumps(echo, separators=(',', ':'), ensure_ascii=True).encode()
        except (ValueError, UnicodeError, json.JSONDecodeError):
            return 409, b''
        except Exception:
            return 503, b''


class DeviceAdapter(Adapter):
    """Bind each request to its currently enrolled registry installation."""
    def __init__(self, authority, registry_path, route, reader=read_reference):
        super().__init__(authority, registry_path, route, None, reader, authorizer=self._authorize_device)

    @staticmethod
    def _authorize_device(path, bearer, reader):
        device = authorize(path, bearer, reader)
        if device is None:
            return None
        item = read_registry(path)['devices'].get(device)
        if not item or item['status'] != 'enrolled':
            return None
        return Principal(device, credential_identity(item['credential_ref']))

    def _enrollment_for(self, principal):
        enrollment = self.authority.current_enrollment(self.route, principal.credential)
        return enrollment if enrollment == principal.installation else None
