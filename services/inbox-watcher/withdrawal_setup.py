"""Explicit, dry-run-first provisioning of a withdrawal route and installation."""
import argparse
import contextlib
import fcntl
import os
import sqlite3
import sys
from pathlib import Path

from device_registry import read_registry
from withdrawal_adapter import credential_identity
from withdrawal_authority import Authority, _identity
from withdrawal_serve import validate_journal


def inspect(db, route):
    if not db.exists():
        return None
    if not db.is_file():
        raise ValueError('journal must be a file')
    with sqlite3.connect(db.resolve().as_uri() + '?mode=ro', uri=True) as conn:
        if conn.execute('PRAGMA user_version').fetchone()[0] != 4 or conn.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('invalid journal')
        row = conn.execute('SELECT kind,revision FROM routes WHERE id=?', (route,)).fetchone()
        if row and row[0] != 'car':
            raise ValueError('route kind conflict')
        # Validate the other required schema even when the route is absent.
        for table in ('enrollments', 'generations', 'withdrawals', 'receipts', 'publication_intents',
                      'unresolved', 'summary_contexts', 'summary_attempts'):
            conn.execute('SELECT * FROM ' + table + ' LIMIT 0')
        return row


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--db', required=True)
    parser.add_argument('--route', required=True)
    parser.add_argument('--registry', required=True)
    sub = parser.add_subparsers(dest='action', required=True)
    enroll = sub.add_parser('enroll')
    enroll.add_argument('device')
    enroll.add_argument('--apply', action='store_true')
    sub.add_parser('status')
    args = parser.parse_args(argv)
    try:
        db, registry, route = Path(args.db), Path(args.registry), args.route
        if not db.is_absolute() or not registry.is_absolute():
            raise ValueError('absolute paths required')
        _identity(route)
        if args.action == 'status':
            validate_journal(db, route)
            with sqlite3.connect(db.resolve().as_uri() + '?mode=ro', uri=True) as conn:
                revision = conn.execute('SELECT revision FROM routes WHERE id=?', (route,)).fetchone()[0]
                count = conn.execute('SELECT count(*) FROM enrollments WHERE route=? AND current=1', (route,)).fetchone()[0]
                unresolved = conn.execute("SELECT count(*) FROM publication_intents i WHERE i.route=? AND (i.state IN ('pending','failed','cancelled') OR (i.state='active' AND i.announced=0) OR EXISTS (SELECT 1 FROM unresolved u WHERE u.generation=i.generation))", (route,)).fetchone()[0]
            print(f'route={route} revision={revision} enrollments={count} unresolved={unresolved}')
            return 0
        _identity(args.device)
        # Hold the registry lock from lookup through the enrollment commit.
        lockpath = registry.with_name(registry.name + '.lock')
        # Dry runs must not create the lock file. Apply uses the mutation lock.
        lock_context = open(lockpath, 'a+b' if args.apply else 'rb') if args.apply or lockpath.exists() else contextlib.nullcontext(None)
        with lock_context as lock:
            if lock is not None:
                fcntl.flock(lock, fcntl.LOCK_SH)
            item = read_registry(registry)['devices'].get(args.device)
            if not item or item['status'] != 'enrolled':
                raise ValueError('device unavailable')
            credential = credential_identity(item['credential_ref'])
            state = inspect(db, route)
            if db.exists():
                with sqlite3.connect(db.resolve().as_uri() + '?mode=ro', uri=True) as conn:
                    rows = conn.execute('SELECT route,enrollment,device,credential,current FROM enrollments WHERE (route=? AND enrollment=?) OR device=? OR credential=?', (route, args.device, args.device, credential)).fetchall()
                expected = (route, args.device, args.device, credential, 1)
                if rows and rows != [expected]:
                    raise ValueError('enrollment conflict')
            else:
                rows = []
            print(f'{"apply" if args.apply else "dry run"}: route={route} device={args.device[:8]}... journal={"existing" if db.exists() else "create"} route_action={"existing" if state else "create"} enrollment={"existing" if rows else "create"}')
            if args.apply:
                for directory in (db.parent, db.parent / 'locks', db.parent / 'scratch'):
                    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
                    if directory.stat().st_mode & 0o077:
                        raise ValueError('state directory permissions must be private')
                authority = Authority(db) if db.exists() else Authority.initialize(db)
                if not state:
                    authority.add_route(route, kind='car')
                if not rows:
                    authority.add_enrollment(route, args.device, args.device, credential=credential)
        return 0
    except Exception:
        print('withdrawal setup refused', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
