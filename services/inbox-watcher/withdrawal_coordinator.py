"""Uninstalled coordinator for serialized synthetic/test publication.

No remover exists here. Every transport used with this class must be the sole
writer for its route and participate in the same key lock. A failed or killed
upload leaves an unresolved intent and blocks a subsequent publication.
"""
import datetime
import fcntl
import hashlib
import os
from pathlib import Path


class Coordinator:
    def __init__(self, authority, lock_dir, transport):
        self.authority = authority
        self.lock_dir = Path(lock_dir)
        self.transport = transport
        if not self.lock_dir.is_dir():
            raise ValueError('lock directory missing')

    def publish(self, route, channel, key, raw, *, memo_key=None, owner=None, reserved=None, finalize=None,
                announcing=None, published=None, retiring=None):
        if not isinstance(raw, bytes):
            raise ValueError('bytes required')
        namespace = self.transport.canonical_namespace(route)
        self.authority.bind_namespace(route, namespace)
        identity = (namespace + '\0' + key).encode()
        name = hashlib.sha256(identity).hexdigest() + '.lock'
        with open(self.lock_dir / name, 'a+b') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            generation = self.authority.begin_publication(route, channel, key, hashlib.sha256(raw).hexdigest(), len(raw),
                                                          memo_key=memo_key, owner=owner)
            try:
                if reserved is not None:
                    reserved(generation)
                self.authority.admit_transport(generation)
                self.transport.put(route, key, raw)
                entries = self.transport.list(route, key)
                matches = [entry for entry in entries if entry.get('key') == key]
                if len(matches) != 1 or type(matches[0].get('size')) is not int or matches[0]['size'] != len(raw):
                    raise ValueError('LIST mismatch')
                stamp = matches[0]['last_modified']
                parsed = datetime.datetime.fromisoformat(stamp.replace('Z', '+00:00'))
                if parsed.tzinfo is None:
                    raise ValueError('LIST timestamp lacks zone')
                stamp = parsed.astimezone(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
                observed = self.transport.get(route, key)
                if not isinstance(observed, bytes) or len(observed) != len(raw) or hashlib.sha256(observed).digest() != hashlib.sha256(raw).digest():
                    raise ValueError('downloaded object does not match publication')
                if finalize is None:
                    self.authority.finish_publication(generation, matches[0]['size'], stamp)
                else:
                    finalize(generation, matches[0]['size'], stamp)
                if announcing is not None:
                    announcing(generation)
                self.authority.mark_announced(generation)
                if published is not None:
                    published(generation)
                return generation
            except BaseException:
                # A caller cleanup failure must never strand a successful
                # authoritative advertisement. Watcher's callback closes and
                # joins its gate first; generic callback errors retain their
                # diagnostic context while durable cleanup still runs.
                try:
                    if retiring is not None:
                        retiring(generation)
                finally:
                    self.authority.fail_publication(generation)
                raise
