"""One-shot API bridge to the governed Wingman Summary producer (HOLOC-143).

One JSON request on stdin, one JSON result on stdout. Bearer, text and audio
never appear in argv, the environment, stderr or an error. `capture` records the
press as a snapshot and `publish` publishes only for that snapshot. The bridge
takes no route, enrollment, revision or deadline policy from the caller.
See HOLOC-143-API-PRODUCER.md.
"""
import base64
import binascii
import contextlib
import fcntl
import json
import os
import re
import signal
import sys
import uuid
from pathlib import Path

from device_registry import authorize, read_reference, read_registry
from wingman_summary import SummaryCapture, SummaryProducer, summary_scope
from withdrawal_adapter import credential_identity
from withdrawal_composition import composition

MAX_REQUEST = 4 * 1024 * 1024
LIFETIME = 'HOLOC_SUMMARY_LIFETIME_SECONDS'
# An upload is a PUT, a LIST and a GET of at most 60 s each (McTransport._run). A Summary
# that expires during one is lost, and fences the route until it is reconciled.
MIN_LIFETIME = 300
_ATTEMPT = re.compile(r'[0-9a-f]{32}\Z')
_PANE = ('pane_session', 'pane_id', 'pid', 'process_start', 'agent_session')


class Refused(Exception):
    """A fixed reason code; never carries request or provider detail."""


def _compose(env, mc, bucket):
    try:
        parts = composition(env, mc, bucket)
        lifetime = env.get(LIFETIME) or ''
        if not parts or not (lifetime.isascii() and lifetime.isdigit()) or int(lifetime) < MIN_LIFETIME:
            raise ValueError('incomplete summary configuration')
        return SummaryProducer(parts['withdrawal_coordinator'], parts['withdrawal_route']), int(lifetime)
    except Exception:
        raise Refused('configuration') from None


def _pane(request):
    pane = request.get('pane')
    if (not isinstance(pane, dict) or set(pane) != set(_PANE)
            or not all(isinstance(v, str) and v for v in pane.values())):
        raise Refused('request')
    return pane


@contextlib.contextmanager
def _press_lock(producer, scope):
    """One change at a time per pane, so a new press or a cancel never stops an upload halfway.

    Half an upload is bytes nobody can account for, which fences every clip on the
    route. Every holder is bounded: a capture or cancel dies at SIGTERM, an upload times out.
    """
    with open(producer.coordinator.lock_dir / ('summary-' + scope + '.lock'), 'a+b') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def _capture(request, env, producer, reader):
    """Record this press. It replaces the pane's earlier Summary, so it needs the device too."""
    pane, source = _pane(request), request.get('source_revision')
    if not isinstance(source, str) or not source:
        raise Refused('request')
    _credential(env, producer, request.get('bearer'), reader)
    scope = summary_scope(pane['pane_session'], pane['pane_id'])
    try:
        producer.reconcile()  # a bridge killed mid-upload could not release its own fence
        with _press_lock(producer, scope):
            revision = producer.authority.summary_snapshot(producer.route, scope, {**pane, 'source_revision': source})
    except Exception:
        raise Refused('context') from None
    return {'revision': revision, 'source_revision': source}


def _cancel(producer, attempt):
    """Withdraw an attempt by name, after any upload in its pane has finished."""
    with _press_lock(producer, producer.status(attempt)['scope']):
        state = producer.cancel(attempt)
    producer.reconcile()
    return state


def _context(producer, scope, pane, captured):
    """The current snapshot, only when it is this exact press of this exact pane."""
    try:
        context = producer.authority.summary_context(producer.route, scope)
    except Exception:
        raise Refused('context') from None
    if (context is None or any(context['binding'][name] != pane[name] for name in _PANE)
            or captured != {'revision': context['revision'], 'source_revision': context['binding']['source_revision']}):
        raise Refused('context')
    return context


def _credential(env, producer, bearer, reader):
    """Resolve the caller through the device registry to a current enrollment."""
    try:
        path = Path(env['HOLOCENE_DEVICE_REGISTRY'])
        # The registry's own mutation lock, as in withdrawal_adapter.Adapter.
        # A later revocation is enforced by that adapter at native admission.
        with open(path.with_name(path.name + '.lock'), 'a+b') as lock:
            fcntl.flock(lock, fcntl.LOCK_SH)
            device = authorize(path, bearer, reader)
            if device is None:
                raise ValueError('unknown device')
            credential = credential_identity(read_registry(path)['devices'][device]['credential_ref'])
            if producer.authority.current_enrollment(producer.route, credential) is None:
                raise ValueError('device not enrolled')
            return credential
    except Exception:
        raise Refused('device') from None


def _publish(request, env, producer, lifetime, reader, stopped, deliver):
    pane = _pane(request)
    named = request.get('attempt')
    if not isinstance(named, str) or not _ATTEMPT.fullmatch(named):
        raise Refused('request')
    try:
        raw = base64.b64decode(request['audio_b64'], validate=True)
    except (KeyError, TypeError, ValueError, binascii.Error):
        raise Refused('request') from None
    credential = _credential(env, producer, request.get('bearer'), reader)
    scope = summary_scope(pane['pane_session'], pane['pane_id'])
    with _press_lock(producer, scope):
        context = _context(producer, scope, pane, request.get('context'))
        if stopped():
            raise Refused('timeout')
        key, text = 'summary/' + uuid.uuid4().hex + '.ogg', request.get('text')
        attempt = None  # set only once this call owns the row, so a reused name cancels nothing
        try:
            capture = SummaryCapture(scope=scope, revision=context['revision'], **context['binding'],
                                     deadline=int(producer.authority.clock()) + lifetime)
            attempt = producer.prepare(capture, text, text, raw, channel='summary', key=key, attempt=named)
            if stopped():
                raise Refused('timeout')
            producer.publish(attempt, text, raw, channel='summary', key=key)
            grant = producer.authority.summary_grant(producer.route, attempt, credential)
            if stopped():
                raise Refused('timeout')
            # Delivery is part of the transaction: an unread result is withdrawn.
            deliver({'ok': True, 'generation': grant})
        except BaseException as error:
            if attempt is not None:
                producer.cancel(attempt)
                producer.reconcile()  # or one failed upload would silence every clip on the route
            raise error if isinstance(error, Refused) else Refused('publication') from None


def handle(request, env, *, mc, bucket, deliver, reader=read_reference, stopped=lambda: False):
    """Run one request. `deliver` receives exactly one result."""
    try:
        if not isinstance(request, dict):
            raise Refused('request')
        producer, lifetime = _compose(env, mc, bucket)
        operation = request.get('op')
        if operation == 'capture':
            deliver({'ok': True, 'context': _capture(request, env, producer, reader)})
        elif operation == 'publish':
            _publish(request, env, producer, lifetime, reader, stopped, deliver)
        elif operation == 'cancel':
            deliver({'ok': True, 'state': _cancel(producer, request.get('attempt'))})
        else:
            raise Refused('request')
    except Refused as error:
        deliver({'ok': False, 'reason': str(error)})
    except Exception:
        # Withdrawal itself failed, so an attempt may still be active. This is not a
        # refusal: the API cancels its named attempt again, and the deadline bounds the rest.
        deliver({'ok': False, 'reason': 'uncertain'})


def main(*, mc=None, bucket=None, reader=read_reference):
    expired = []
    if mc is None:
        import memo_common
        mc, bucket = memo_common.mc, memo_common.BUCKET

    def deliver(result):
        sys.stdout.write(json.dumps(result, separators=(',', ':')) + '\n')
        sys.stdout.flush()

    try:
        raw = sys.stdin.buffer.read(MAX_REQUEST + 1)
        request = json.loads(raw) if len(raw) <= MAX_REQUEST else None
    except ValueError:
        request = None
    if isinstance(request, dict) and request.get('op') == 'publish':
        # The API's timeout sends SIGTERM. Dying mid-upload would leave bytes nobody can
        # account for and fence the whole route, so finish the bounded transport, then
        # withdraw the exact generation instead of returning it. Every other operation
        # keeps the default: a blocked capture must die at once, or it holds the text.
        signal.signal(signal.SIGTERM, lambda *_: expired.append(True))
    try:
        handle(request, os.environ, mc=mc, bucket=bucket, deliver=deliver, reader=reader,
               stopped=lambda: bool(expired))
    except OSError:  # the caller is gone; anything published was already withdrawn
        os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
