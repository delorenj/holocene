"""Opt-in proxy client for the existing withdrawal HTTP adapter.

No enrollment, credential material, journal initialization or service is created.
The caller supplies one existing scope-bound ledger and the registry's reference
reader. Missing/bad configuration and failed reads cannot admit audio.
"""
import contextlib
import hashlib
import ipaddress
import re
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from withdrawal_admission import Admission

_ID = re.compile(r'[A-Za-z0-9_-]{1,128}\Z')
_REF = re.compile(r'op://DeLoSecrets/[^/?#\r\n]+/[^/?#\r\n]+\Z', re.I)
_KEYS = ('HOLOC_WITHDRAWAL_URL', 'HOLOC_WITHDRAWAL_ROUTE',
         'HOLOC_WITHDRAWAL_ENROLLMENT', 'HOLOC_WITHDRAWAL_CREDENTIAL_REF',
         'HOLOC_WITHDRAWAL_JOURNAL')


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class AuthorityHttpSource:
    def __init__(self, url, reference, reader):
        parsed = urllib.parse.urlsplit(url)
        if (parsed.scheme not in ('http', 'https') or not parsed.hostname or
                parsed.username is not None or parsed.password is not None or
                parsed.path != '/v1/withdrawal' or parsed.query or parsed.fragment):
            raise ValueError('invalid authority URL')
        if parsed.scheme == 'http':
            try:
                loopback = ipaddress.ip_address(parsed.hostname).is_loopback
            except ValueError:
                loopback = False
            if not loopback:
                raise ValueError('cleartext authority must be loopback IP')
        if not isinstance(reference, str) or not _REF.fullmatch(reference):
            raise ValueError('credential reference required')
        if not callable(reader):
            raise ValueError('reference reader required')
        self.url, self.reference, self.reader = url, reference, reader
        # Never leak bearer via HTTP_PROXY or a redirect. HTTPS uses the system
        # trust store; credentials are resolved in memory at each read.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())

    def __call__(self):
        secret = self.reader(self.reference)
        if (not isinstance(secret, str) or not 32 <= len(secret) <= 256 or
                not secret.isascii() or any(ord(c) < 33 or ord(c) > 126 for c in secret) or
                secret.startswith('op://')):
            raise ValueError('credential unavailable')
        req = urllib.request.Request(self.url, headers={'Authorization': 'Bearer ' + secret,
                                                        'Accept': 'application/json'}, method='GET')
        try:
            with self.opener.open(req, timeout=1.5) as response:
                if response.status != 200:
                    raise ValueError('authority unavailable')
                raw = response.read(1024 * 1024 + 1)
        except urllib.error.HTTPError as error:
            error.close()
            raise ValueError('authority unavailable') from None
        if not 0 < len(raw) <= 1024 * 1024:
            raise ValueError('authority response size')
        return raw


def bind_journal(path, route, enrollment, reference):
    """Explicit private provisioning of reference identity; never called at startup."""
    if not _REF.fullmatch(reference):
        raise ValueError('credential reference required')
    identity = hashlib.sha256(reference.encode('utf-8')).hexdigest()
    with contextlib.closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=rw', uri=True)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        if db.execute('SELECT route,enrollment FROM scope').fetchall() != [(route, enrollment)]:
            raise ValueError('journal scope')
        db.execute('CREATE TABLE credential_reference (identity TEXT NOT NULL)')
        db.execute('INSERT INTO credential_reference VALUES (?)', (identity,))


def configured_admission(env, reader):
    """Return None for absent config; incomplete config is an error, never fallback."""
    values = [env.get(k) for k in _KEYS]
    if not any(values):
        return None
    if not all(isinstance(v, str) and v for v in values):
        raise ValueError('incomplete authority configuration')
    url, route, enrollment, reference, journal = values
    if not _ID.fullmatch(route) or not _ID.fullmatch(enrollment):
        raise ValueError('invalid scope')
    path = Path(journal)
    if not path.is_absolute() or not path.is_file():
        raise ValueError('existing admission journal required')
    source = AuthorityHttpSource(url, reference, reader)
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + '?mode=rw', uri=True)) as db:
        if (db.execute('SELECT route,enrollment FROM scope').fetchall() != [(route, enrollment)] or
                db.execute('SELECT identity FROM credential_reference').fetchall() !=
                [(hashlib.sha256(reference.encode('utf-8')).hexdigest(),)]):
            raise ValueError('journal scope/reference mismatch')
    return Admission(route, enrollment, source, path)
