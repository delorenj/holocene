"""Test-only private world for summary_bridge: disposable journal, registry and bucket.

The bridge, composition, authority, coordinator and mc transport are the real
ones. Only the mc process and the vault read are replaced, from this file; the
bridge itself has no test switch. The test plays the context owner.

CLI (used by apps/api/src/wingman-summary-bridge.test.ts), always with a private root:
  init ROOT | owner ROOT REVISION SOURCE | snapshot ROOT | bridge ROOT
"""
import datetime
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

import summary_bridge
from device_registry import put_device
from wingman_summary import summary_scope
from withdrawal_adapter import credential_identity
from withdrawal_authority import Authority

BEARER = 'd' * 40
REFERENCE = 'op://DeLoSecrets/test-only/credential'
PANE = dict(pane_session='Workspace', pane_id='0', pid='100', process_start='4242',
            agent_session='11111111-1111-1111-1111-111111111111')
BUCKET = 'private-car'


def reader(reference, timeout=None):
    return BEARER if reference == REFERENCE else 'x' * 40


class FakeMc:
    """The mc argv McTransport issues, against ROOT/bucket."""
    def __init__(self, root):
        self.bucket, self.hook = Path(root) / 'bucket', None

    def __call__(self, *args, timeout):
        prefix = 'fixture/' + BUCKET + '/'
        out = ''
        if args[0] == 'ls':
            folder = self.bucket / args[-1].removeprefix(prefix)
            for path in sorted(folder.iterdir()):
                stamp = datetime.datetime.fromtimestamp(path.stat().st_mtime, datetime.timezone.utc)
                out += json.dumps(dict(status='success', type='file', key=path.name, size=path.stat().st_size,
                                       lastModified=stamp.isoformat().replace('+00:00', 'Z'))) + '\n'
        elif args[-1].startswith(prefix):
            target = self.bucket / args[-1].removeprefix(prefix)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(args[-2], target)
            if self.hook:
                self.hook()
        else:
            shutil.copyfile(self.bucket / args[-2].removeprefix(prefix), args[-1])
        return subprocess.CompletedProcess(args, 0, out, '')


def environment(root):
    root = Path(root)
    return dict(HOLOC_WATCHER_AUTHORITY_DB=str(root / 'authority.db'), HOLOC_WATCHER_LOCK_DIR=str(root / 'locks'),
                HOLOC_WATCHER_SCRATCH_DIR=str(root / 'scratch'), HOLOC_WATCHER_CAR_ROUTE='car',
                HOLOC_WATCHER_ROUTE_BUCKETS=json.dumps({'car': BUCKET}), HOLOC_WATCHER_MC_ALIAS='fixture',
                HOLOC_WATCHER_MC_ENDPOINT='https://private.invalid', HOLOC_SUMMARY_LIFETIME_SECONDS='120',
                HOLOCENE_DEVICE_REGISTRY=str(root / 'devices.json'))


def init(root):
    root = Path(root)
    for name in ('locks', 'scratch', 'bucket'):
        (root / name).mkdir()
    put_device(root / 'devices.json', 'car-phone', REFERENCE, reader)
    authority = Authority.initialize(root / 'authority.db')
    authority.add_route('car', 'car')
    authority.add_enrollment('car', 'epoch-1', 'car-phone', credential=credential_identity(REFERENCE))
    return authority


def owner(authority, revision, source, **changes):
    authority.summary_set_context('car', summary_scope(PANE['pane_session'], PANE['pane_id']), revision,
                                  {**PANE, 'source_revision': source, **changes})


def snapshot(authority):
    return json.loads(authority.snapshot('car', 'epoch-1', credential_identity(REFERENCE),
                                         installation='car-phone', version='earshot-withdrawal.v2'))


def bridge(root):
    root = Path(root)
    os.environ.update(environment(root))
    mc = FakeMc(root)

    def stall():
        """ROOT/stall holds the upload open until the caller's SIGTERM has arrived."""
        if (root / 'stall').exists():
            (root / 'uploading').touch()
            time.sleep(float((root / 'stall').read_text()))
    mc.hook = stall
    return summary_bridge.main(mc=mc, bucket=BUCKET, reader=reader)


if __name__ == '__main__':
    command, root = sys.argv[1:3]
    if command == 'init':
        init(root)
    elif command == 'owner':
        owner(Authority(Path(root) / 'authority.db'), int(sys.argv[3]), sys.argv[4])
    elif command == 'snapshot':
        print(json.dumps(snapshot(Authority(Path(root) / 'authority.db'))))
    elif command == 'bridge':
        sys.exit(bridge(root))
