"""Uninstalled coordinator for serialized synthetic/test publication and removal.

Every transport used with this class must be the sole writer for its route and
participate in the same key lock. A failed or killed upload leaves an unresolved
intent, which fences the route until `reconcile` withdraws it. The remover (HOLOC-109) takes the
SAME per-namespace/key lock as publication, re-checks the authority's quorum
inside it and only then touches the object, so a newer round's PUT can never
interleave with an older generation's removal.
"""
import contextlib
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

    @contextlib.contextmanager
    def _key_lock(self, namespace, key, *, blocking=True):
        """Physical-key lock shared by publish and remove. Yields whether it is held."""
        identity = (namespace + '\0' + key).encode()
        name = hashlib.sha256(identity).hexdigest() + '.lock'
        with open(self.lock_dir / name, 'a+b') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                yield False
                return
            yield True

    def publish(self, route, channel, key, raw, *, memo_key=None, owner=None, reserved=None, finalize=None,
                announcing=None, published=None, retiring=None, summary_attempt=None):
        if not isinstance(raw, bytes):
            raise ValueError('bytes required')
        namespace = self.transport.canonical_namespace(route)
        self.authority.bind_namespace(route, namespace)
        with self._key_lock(namespace, key):
            opts = dict(memo_key=memo_key, owner=owner)
            if summary_attempt is not None:
                if any(callback is not None for callback in (finalize, announcing, published, retiring)):
                    raise ValueError('summary publication callbacks forbidden')
                opts['summary_attempt'] = summary_attempt
            generation = self.authority.begin_publication(route, channel, key, hashlib.sha256(raw).hexdigest(), len(raw), **opts)
            try:
                if reserved is not None:
                    reserved(generation)
                self.authority.admit_transport(generation)
                self.transport.put(route, key, raw)
                if summary_attempt is not None:
                    self.authority._finish_verified_summary(generation, route, key, raw, self.transport)
                else:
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

    def reconcile(self, route):
        """Release every fence on the route whose publisher is gone. Returns what it released.

        Needs no transport I/O. A held key lock means that publisher is still working, so
        its generation is left alone. See Authority.retire_fenced for why this is safe.
        """
        fenced = self.authority.fenced_publications(route)
        if not fenced:
            return []
        namespace = self.transport.canonical_namespace(route)
        self.authority.bind_namespace(route, namespace)  # the lock name depends on it: refuse a changed mapping
        released = []
        for row in fenced:
            with self._key_lock(namespace, row['key'], blocking=False) as held:
                state = self.authority.retire_fenced(route, row['generation']) if held else None
            if state is not None:
                released.append(dict(row, state=state))
        return released

    def remove(self, route, generation, key, *, now=None):
        """Physically remove one retired generation's object, if and only if the
        authority still accepts it under the publication key lock.

        Returns True when the object is confirmed absent and the obligation was
        cleared, False when it is (no longer) eligible or a publisher holds the
        key (deferred: nothing recorded, the next drain re-checks). Transport and
        ledger failures propagate; the caller records a retry, never a success.
        """
        namespace = self.transport.canonical_namespace(route)
        with self._key_lock(namespace, key, blocking=False) as held:
            if not held:
                return False
            if not self.authority.removal_eligible(route, generation, key=key, namespace=namespace, now=now):
                return False
            self.transport.remove(route, key)
            self.authority.record_removal_success(route, generation, now=now)
            return True
