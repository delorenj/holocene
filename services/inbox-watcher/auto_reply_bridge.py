"""Durable admission for a car's spoken answer, with no writes to watcher state.

The API sends one JSON request on stdin. Only fixed error codes leave on failure.
"""
import json
import os
import re
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import memo_common as mc

FIELDS = {'v', 'request_id', 'memo_id', 'reply_key', 'device', 'text', 'spoken_at'}
DEVICE = re.compile(r'[A-Za-z0-9_-]{1,64}\Z')
AGENT = re.compile(r'[A-Za-z0-9_-]{1,128}\Z')


def valid(request, now):
    if not isinstance(request, dict) or set(request) != FIELDS:
        return False
    try:
        rid = uuid.UUID(request['request_id'])
        mid = uuid.UUID(request['memo_id'])
        if str(rid) != request['request_id'] or rid.version != 4 or str(mid) != request['memo_id']:
            return False
    except (ValueError, TypeError, AttributeError, KeyError):
        return False
    text, device, reply, spoken = (request[k] for k in ('text', 'device', 'reply_key', 'spoken_at'))
    return (type(request['v']) is int and request['v'] == 1 and isinstance(device, str) and DEVICE.fullmatch(device)
            and isinstance(reply, str) and len(reply) <= 1024 and reply.startswith('replies/')
            and isinstance(text, str) and 0 < len(text) <= 2000 and bool(text.strip())
            and not any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in text)
            and type(spoken) is int and 0 <= spoken <= now + 60000)


def memo_key(agent, request):
    stamp = datetime.fromtimestamp(request['spoken_at'] / 1000, timezone.utc)
    return f'inbox/{agent}/{stamp:%Y/%m/%d}/{stamp:%H%M%S}Z-text-{request["request_id"]}.txt'


def _answer(record, status):
    return 202, {'status': status, **record['result']}


def admit(request, state_dir, *, now=None, route=mc.registry_route):
    now = int(time.time() * 1000) if now is None else now
    if not valid(request, now):
        return 400, {'error': 'invalid'}
    directory = Path(state_dir)
    spool = directory / 'text-memos'
    target = spool / (request['request_id'] + '.json')

    def existing():
        try:
            record = json.loads(target.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return None
        if record.get('request') != request:
            return 409, {'error': 'conflict'}
        return _answer(record, 'duplicate')

    try:
        prior = existing()
        if prior:
            return prior
        state = json.loads((directory / 'state.json').read_text(encoding='utf-8'))
        memos = state.get('memos', {})
        memo = next((m for m in memos.values() if m.get('memo_id') == request['memo_id']), None)
        if memo is None:
            return 404, {'error': 'unknown_reply'}
        reply = request['reply_key']
        keys = [memo.get('reply_key'), memo.get('voiced_one'), (memo.get('conv') or {}).get('reply_key')]
        keys += [f.get('reply_key') for f in (memo.get('followups') or []) if isinstance(f, dict)]
        keys += list((memo.get('voiced_keys') or {}).values())
        def matches(key):
            if not isinstance(key, str):
                return False
            if reply == key:
                return True
            stem = key.removesuffix('.ogg')
            chunk = re.fullmatch(re.escape(stem) + r'-c([0-9]{2})of([0-9]{2})\.opus', reply) if key.endswith('.ogg') else None
            count = memo.get('reply_chunks')
            return bool(chunk and type(count) is int and int(chunk.group(2)) == count and 1 <= int(chunk.group(1)) <= count)
        matched = next((key for key in keys if matches(key)), None)
        if not matched:
            return 404, {'error': 'unknown_reply'}
        match = re.match(r'^replies/(\d{4}/\d{2}/\d{2})/(\d{6})Z-', matched)
        if not match:
            return 404, {'error': 'unknown_reply'}
        stamp = datetime.strptime(match.group(1) + '/' + match.group(2), '%Y/%m/%d/%H%M%S').replace(tzinfo=timezone.utc)
        if now - request['spoken_at'] > 15 * 60_000 or now - int(stamp.timestamp() * 1000) > 135 * 60_000:
            return 410, {'error': 'expired'}
        agent = memo.get('agent')
        if not isinstance(agent, str) or not AGENT.fullmatch(agent):
            return 422, {'error': 'unroutable'}
        routing = route(agent)
        if routing.get('ok') is None:
            return 503, {'error': 'unavailable'}
        if not routing.get('ok'):
            return 422, {'error': 'unroutable'}
        key = memo_key(agent, request)
        followup = next((f for f in (memo.get('followups') or []) if isinstance(f, dict) and f.get('reply_key') == matched), None)
        preview = (followup.get('reply_text') if followup else memo.get('reply_text')) or ''
        record = {'request': request, 'result': {'memo_id': mc.memo_id_for(key), 'key': key, 'agent': agent,
                  'agent_name': mc.spoken_name(agent, routing)}, 'reply_preview': str(preview)[:300]}
        spool.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix='.admit-', dir=spool)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(record, f, ensure_ascii=True, separators=(',', ':'))
                f.flush()
                os.fsync(f.fileno())
            try:
                os.link(name, target)
            except FileExistsError:
                return existing()
            dirfd = os.open(spool, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(dirfd)
            finally:
                os.close(dirfd)
        finally:
            os.unlink(name)
        return _answer(record, 'accepted')
    except (OSError, ValueError, TypeError, KeyError, AttributeError, OverflowError):
        return 503, {'error': 'unavailable'}


def main():
    try:
        raw = sys.stdin.buffer.read(16385)
        request = json.loads(raw) if len(raw) <= 16384 else None
        status, body = admit(request, mc.STATE_DIR)
    except Exception:
        status, body = 503, {'error': 'unavailable'}
    print(json.dumps({'status_code': status, 'body': body}, separators=(',', ':')))


if __name__ == '__main__':
    main()
