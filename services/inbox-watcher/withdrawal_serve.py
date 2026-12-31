"""Opt-in process for the withdrawal HTTP endpoint; never provisions state."""
import os
import signal
import sqlite3
import sys
import threading
from pathlib import Path

from device_registry import read_registry
from withdrawal_adapter import DeviceAdapter
from withdrawal_authority import Authority
from withdrawal_http import server

KEYS = ('HOLOC_WATCHER_AUTHORITY_DB', 'HOLOC_WATCHER_CAR_ROUTE',
        'HOLOCENE_DEVICE_REGISTRY', 'HOLOC_WITHDRAWAL_BIND', 'HOLOC_WITHDRAWAL_PORT')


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
        # Verify required tables and columns without mutating the journal.
        for table, columns in {
            'enrollments': 'route,enrollment,device,credential,current',
            'generations': 'generation,route,channel,key,sha,size,published_at,active',
            'withdrawals': 'request,generation', 'receipts': 'route,enrollment,request',
            'publication_intents': 'generation,route,state,announced',
            'unresolved': 'generation,reason',
            'summary_contexts': 'route,scope,revision,binding',
            'summary_attempts': 'attempt,route,scope,revision,binding,deadline,state,generation',
        }.items():
            db.execute(f'SELECT {columns} FROM {table} LIMIT 0')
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
