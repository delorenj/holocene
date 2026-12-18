"""Injected mc LIST/copy/remove transport. Not wired to live publication or deletion.

The injected callback has memo_common.mc's CompletedProcess interface. A route
is an explicit bucket mapping, never a device credential or a dynamic lookup.
`remove` is only ever called by Coordinator.remove after the authority quorum.
"""
import datetime
import json
import os
from pathlib import Path
import re
import tempfile

_MAX = 50 * 1024 * 1024
_REMOVE_TIMEOUT = 20  # per mc call; one removal is at most LIST + rm + LIST
_ID = re.compile(r'[A-Za-z0-9_][A-Za-z0-9_-]{0,127}\Z')
_BUCKET = re.compile(r'[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\Z')
_PART = re.compile(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}\Z')
_TIMESTAMP = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)\Z')
_TYPES = {'.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.oga': 'audio/ogg',
          '.mp3': 'audio/mpeg', '.wav': 'audio/x-wav', '.m4a': 'audio/mp4',
          '.webm': 'audio/webm', '.txt': 'text/plain', '.json': 'application/json'}


def _valid_key(key):
    if (not isinstance(key, str) or len(key) > 512 or '/' not in key
            or not all(_PART.fullmatch(part) and part not in ('.', '..') for part in key.split('/'))):
        raise ValueError('invalid object key')
    return key


def _timestamp(value):
    if not isinstance(value, str) or not _TIMESTAMP.fullmatch(value):
        raise ValueError('invalid LIST timestamp')
    try:
        parsed = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError('timestamp lacks timezone')
    except (ValueError, OverflowError) as exc:
        raise ValueError('invalid LIST timestamp') from exc
    return value


def _json_record(line):
    def pairs(items):
        obj = {}
        for k, v in items:
            if k in obj:
                raise ValueError('duplicate JSON field')
            obj[k] = v
        return obj
    try:
        obj = json.loads(line, object_pairs_hook=pairs)
    except (ValueError, TypeError) as exc:
        raise ValueError('malformed LIST record') from exc
    if not isinstance(obj, dict) or obj.get('status') != 'success' or obj.get('type') != 'file':
        raise ValueError('invalid LIST status or type')
    return obj


class McTransport:
    def __init__(self, routes, mc, alias, scratch_dir, *, canonical_endpoint):
        if not isinstance(canonical_endpoint, str) or not canonical_endpoint.startswith('https://') or canonical_endpoint.endswith('/') or any(ch.isspace() for ch in canonical_endpoint):
            raise ValueError('explicit canonical endpoint required')
        self._endpoint = canonical_endpoint
        if not isinstance(routes, dict) or not routes or not callable(mc):
            raise ValueError('explicit route map and callback required')
        if not isinstance(alias, str) or not _ID.fullmatch(alias):
            raise ValueError('invalid alias')
        for route, bucket in routes.items():
            if (not isinstance(route, str) or not _ID.fullmatch(route)
                    or not isinstance(bucket, str) or not _BUCKET.fullmatch(bucket)
                    or '..' in bucket or '.-' in bucket or '-.' in bucket):
                raise ValueError('invalid route mapping')
        self._routes = dict(routes)
        self._mc = mc
        self._alias = alias
        self._scratch = Path(scratch_dir)
        if not self._scratch.is_dir():
            raise ValueError('scratch directory missing')

    def canonical_namespace(self, route):
        if route not in self._routes:
            raise ValueError('unknown route')
        return self._endpoint + '/' + self._routes[route]

    def _target(self, route, key):
        if not isinstance(route, str) or route not in self._routes:
            raise ValueError('unknown route')
        return f'{self._alias}/{self._routes[route]}/{_valid_key(key)}'

    def _run(self, *args, timeout=60):
        result = self._mc(*args, timeout=timeout)
        if type(result.returncode) is not int or result.returncode != 0:
            raise RuntimeError('mc command failed')
        return result

    def put(self, route, key, raw):
        target = self._target(route, key)
        if not isinstance(raw, bytes) or len(raw) > _MAX:
            raise ValueError('bounded immutable bytes required')
        content_type = _TYPES.get(Path(key).suffix.lower())
        if content_type is None:
            raise ValueError('unsupported content type')
        with tempfile.TemporaryDirectory(prefix='withdrawal-', dir=self._scratch) as directory:
            path = Path(directory) / 'upload'
            with path.open('xb') as stream:
                os.chmod(path, 0o600)
                stream.write(raw)
            self._run('cp', '--quiet', '--attr', 'Content-Type=' + content_type, str(path), target)

    def list(self, route, key, *, timeout=60):
        target = self._target(route, key)
        # List the enclosing prefix, not stat: s3direct serves exactly this as
        # ListObjects and mc reports either prefix-relative or bucket-relative keys.
        prefix, basename = key.rsplit('/', 1)
        url = target[:-(len(basename))]
        result = self._run('ls', '--recursive', '--json', url, timeout=timeout)
        if not isinstance(result.stdout, str) or len(result.stdout) > 8 * 1024 * 1024:
            raise ValueError('invalid or oversized LIST output')
        match = None
        for line in result.stdout.splitlines():
            if not line.strip():
                raise ValueError('empty LIST record')
            obj = _json_record(line)
            listed = obj.get('key')
            size = obj.get('size')
            if (not isinstance(listed, str) or not listed or len(listed) > 512
                    or not all(_PART.fullmatch(part) for part in listed.split('/'))
                    or type(size) is not int or not 0 <= size <= _MAX):
                raise ValueError('invalid LIST key or size')
            stamp = _timestamp(obj.get('lastModified'))
            # A bucket-relative full key could also be a nested prefix-relative
            # key. It cannot prove identity without a source-provided discriminator.
            if listed == key and listed != basename:
                raise ValueError('ambiguous LIST key')
            if listed == basename:
                if match is not None:
                    raise ValueError('duplicate LIST key')
                match = {'key': key, 'size': size, 'last_modified': stamp}
        return [] if match is None else [match]

    def get(self, route, key):
        target = self._target(route, key)
        with tempfile.TemporaryDirectory(prefix='withdrawal-', dir=self._scratch) as directory:
            path = Path(directory) / 'download'
            # A private directory prevents other users replacing the destination.
            self._run('cp', '--quiet', target, str(path))
            with path.open('rb') as stream:
                raw = stream.read(_MAX + 1)
            if len(raw) > _MAX:
                raise ValueError('download exceeds bound')
            return raw

    def remove(self, route, key):
        """Idempotently remove exactly one object (never a prefix, never recursive).

        Absence is decided by the same validated LIST used for publication, not
        by parsing `mc rm` errors: an object that is already gone is success
        (returns False), a removed object is confirmed absent afterwards (returns
        True). Anything still listed, or any LIST/rm transport error, raises so
        the obligation stays queued for a bounded retry. Every call is bounded.
        """
        target = self._target(route, key)
        if not self.list(route, key, timeout=_REMOVE_TIMEOUT):
            return False
        result = self._mc('rm', '--quiet', target, timeout=_REMOVE_TIMEOUT)
        if self.list(route, key, timeout=_REMOVE_TIMEOUT):
            code = result.returncode if type(result.returncode) is int else 'invalid'
            raise RuntimeError(f'object still listed after mc rm (rc={code})')
        return True
