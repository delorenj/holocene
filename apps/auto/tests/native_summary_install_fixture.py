"""The whole server half of Wingman Summary audio in a private directory, for the JVM end-to-end test.

Real: device registry, withdrawal_setup, summary_bridge, journal, coordinator, mc transport and the HTTP
service, composed exactly as withdrawal_serve does. Replaced: the mc process (a directory) and the vault
read. Nothing here reaches a live registry, bucket or journal. JSON lines on stdin/stdout.
"""
import base64
import contextlib
import io
import json
import sqlite3
import sys
import tempfile
import threading
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'services' / 'inbox-watcher'))
import device_registry
import summary_bridge
import summary_bridge_fixture as fx
import withdrawal_setup
from withdrawal_adapter import DeviceAdapter
from withdrawal_http import server
from withdrawal_serve import validate_journal


def main():
    secrets = {}
    reader = lambda reference, timeout=None: secrets[reference]
    with tempfile.TemporaryDirectory(prefix='native-summary-install-') as tmp:
        root = Path(tmp) / 'state'
        env = fx.environment(root)
        registry = Path(env['HOLOCENE_DEVICE_REGISTRY'])
        root.mkdir(mode=0o700)
        (root / 'bucket').mkdir()
        mc, http, attempts = fx.FakeMc(root), None, {}

        def bridge(request):
            answers = []
            summary_bridge.handle(request, env, mc=mc, bucket=fx.BUCKET, deliver=answers.append, reader=reader)
            return answers[0]

        for line in sys.stdin:
            command = json.loads(line)
            op = command['op']
            try:
                if op == 'enroll':
                    reference = 'op://DeLoSecrets/fixture-' + command['device'][-6:] + '/credential'
                    secrets[reference] = command['secret']
                    device_registry.put_device(registry, command['device'], reference, reader)
                    with contextlib.redirect_stdout(io.StringIO()):
                        code = withdrawal_setup.main(['--db', env['HOLOC_WATCHER_AUTHORITY_DB'], '--route', 'car',
                                                      '--registry', str(registry), 'enroll', command['device'], '--apply'])
                    reply = dict(code=str(code))
                elif op == 'serve':
                    authority = validate_journal(env['HOLOC_WATCHER_AUTHORITY_DB'], 'car')
                    http = server(DeviceAdapter(authority, registry, 'car', reader))
                    threading.Thread(target=http.serve_forever, daemon=True).start()
                    reply = dict(port=str(http.server_port))
                elif op == 'press':
                    pane = dict(fx.PANE, pane_id=command.get('pane', '0'))
                    caller = dict(bearer=command['bearer'], pane=pane)
                    captured = bridge(dict(caller, op='capture', source_revision=uuid.uuid4().hex))
                    reply = captured
                    if captured['ok']:
                        attempt = uuid.uuid4().hex
                        reply = bridge(dict(caller, op='publish', attempt=attempt, context=captured['context'],
                                            text='synthetic narration', audio_b64=command['audio']))
                        if reply['ok']:
                            attempts[reply['generation']['generation_id']] = attempt
                            reply = reply['generation']
                elif op == 'cancel':
                    reply = bridge(dict(op='cancel', attempt=attempts[command['generation']]))
                elif op == 'revoke':
                    device_registry.revoke_device(registry, command['device'])
                    reply = dict(ok='revoked')
                elif op == 'receipts':
                    with contextlib.closing(sqlite3.connect(env['HOLOC_WATCHER_AUTHORITY_DB'])) as db:
                        reply = dict(count=str(db.execute('SELECT count(*) FROM receipts WHERE enrollment=?', (command['device'],)).fetchone()[0]))
                elif op == 'quit':
                    reply = dict(ok='bye')
                else:
                    raise ValueError('unknown op')
            except Exception as error:
                reply = dict(error=type(error).__name__ + ': ' + str(error))
            # The app's strict parser, which reads these lines, takes no booleans.
            print(json.dumps({name: str(value) for name, value in reply.items()}), flush=True)
            if op == 'quit':
                break
        if http:
            http.shutdown()


if __name__ == '__main__':
    main()
