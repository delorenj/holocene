"""Source-only Wingman Summary adapter; never composes itself into a live service.

The context writer and synthesis caller are trusted integration boundaries. See
HOLOC-141-CHECKPOINT.md before wiring: polling an unrelated mutable source is
not a substitute for the serialized owner invalidation contract.
"""
from dataclasses import dataclass
import hashlib


def summary_scope(pane_session, pane_id):
    """The one scope name a context owner and the publisher share for a pane.

    Process and session are deliberately excluded: a new process in the same
    pane must advance this scope, not open a second one beside a stale capture.
    """
    if not all(isinstance(v, str) and v and '\0' not in v for v in (pane_session, pane_id)):
        raise ValueError('pane identity required')
    return 'pane-' + hashlib.sha256((pane_session + '\0' + pane_id).encode()).hexdigest()


@dataclass(frozen=True)
class SummaryCapture:
    scope: str
    revision: int
    pane_session: str
    pane_id: str
    pid: str
    process_start: str
    agent_session: str
    source_revision: str
    deadline: int  # trusted absolute Unix seconds; no inferred TTL

    def binding(self):
        return {name: getattr(self, name) for name in (
            'pane_session', 'pane_id', 'pid', 'process_start', 'agent_session', 'source_revision')}


class SummaryProducer:
    def __init__(self, coordinator, route):
        self.coordinator = coordinator
        self.authority = coordinator.authority
        self.route = route

    def prepare(self, capture, text, synthesis_text, raw, *, channel, key, attempt=None):
        if not isinstance(capture, SummaryCapture) or not isinstance(raw, bytes) or not raw:
            raise ValueError('trusted capture and audio bytes required')
        if not isinstance(text, str) or text != synthesis_text:
            raise ValueError('full synthesis text mismatch')
        return self.authority.summary_prepare(self.route, capture.scope, capture.revision, capture.binding(), text,
                                              capture.deadline, channel, key, hashlib.sha256(raw).hexdigest(), len(raw),
                                              attempt=attempt)

    def publish(self, attempt, text, raw, *, channel, key):
        # Recheck the caller's full text and bytes against the durable capture before
        # the coordinator enters the authority's transactional reservation.
        self.authority.summary_match(self.route, attempt, text, channel, key, raw)
        return self.coordinator.publish(self.route, channel, key, raw, summary_attempt=attempt)

    def cancel(self, attempt):
        return self.authority.summary_cancel(self.route, attempt)

    def status(self, attempt):
        return self.authority.summary_status(self.route, attempt)

    def withdraw(self, attempt):
        status = self.status(attempt)
        if status['state'] == 'withdrawn':
            return self.authority.withdraw(self.route, status['channel'], status['key'], status['generation'])
        if status['state'] != 'active':
            raise ValueError('summary is not active')
        return self.authority.withdraw(self.route, status['channel'], status['key'], status['generation'])
