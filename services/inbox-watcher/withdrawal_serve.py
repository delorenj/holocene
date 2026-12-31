"""Opt-in process for the withdrawal HTTP endpoint; never provisions state."""
import contextlib
import os
import signal
import sqlite3
import sys
import tempfile
import threading
from pathlib import Path

from device_registry import read_registry
from withdrawal_adapter import DeviceAdapter
from withdrawal_authority import Authority
from withdrawal_http import server

KEYS = ('HOLOC_WATCHER_AUTHORITY_DB', 'HOLOC_WATCHER_CAR_ROUTE',
        'HOLOCENE_DEVICE_REGISTRY', 'HOLOC_WITHDRAWAL_BIND', 'HOLOC_WITHDRAWAL_PORT')


def _schema(db):
    tables = [name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'")]
    indexes = {name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL")}
    return {name: [tuple(row[1:]) for row in db.execute(f'PRAGMA table_info("{name}")')] for name in tables}, indexes


def require_schema(db):
    """Read-only. Every table, column and index a new journal gets, taken from the authority itself."""
    with tempfile.TemporaryDirectory() as scratch:
        reference = Path(scratch) / 'reference.db'
        Authority.initialize(reference)
        with contextlib.closing(sqlite3.connect(reference)) as fresh:
            tables, indexes = _schema(fresh)
    have_tables, have_indexes = _schema(db)
    if any(have_tables.get(name) != columns for name, columns in tables.items()) or not indexes <= have_indexes:
        raise ValueError('incomplete journal schema')


def validate_journal(path, route):
    path = Path(path)
    if not path.is_absolute() or not path.is_file():
        raise ValueError('existing absolute journal required')
    with sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True) as db:
        if db.execute('PRAGMA user_version').fetchone()[0] != 4 or db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('invalid journal schema')
        row = db.execute('SELECT kind FROM routes WHERE id=?', (route,)).fetchone()
        if row != ('car',):
            raise ValueError('existing car route required')
        require_schema(db)
    return Authority(path)


def configured_server(env):
    values = [env.get(k) for k in KEYS]
    if not any(k in env for k in ('HOLOC_WATCHER_AUTHORITY_DB', 'HOLOC_WATCHER_CAR_ROUTE',
                                   'HOLOC_WITHDRAWAL_BIND', 'HOLOC_WITHDRAWAL_PORT')):
        return None
    if not all(isinstance(value, str) and value for value in values):
        raise ValueError('incomplete withdrawal configuration')
    db, route, registry, bind, port = values
    if not Path(registry).is_absolute() or not Path(registry).is_file():
        raise ValueError('existing absolute registry required')
    if not port.isascii() or not port.isdigit() or not 1 <= int(port) <= 65535:
        raise ValueError('invalid port')
    authority = validate_journal(db, route)
    read_registry(registry)
    return server(DeviceAdapter(authority, registry, route), bind, int(port))


def main():
    try:
        http = configured_server(os.environ)
        if http is None:
            print('withdrawal service is not configured')
            return 0
        signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=http.shutdown, daemon=True).start())
        try:
            http.serve_forever()
        finally:
            http.server_close()
        return 0
    except Exception:
        print('withdrawal service configuration or startup failed', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
