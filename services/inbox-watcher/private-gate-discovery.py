#!/usr/bin/env python3
"""Discover once per namespace and execute a verified portion of that discovery."""
import hashlib
import json
from collections import Counter
from pathlib import Path
import sys
import unittest

# The real-router path performs three ~1.05s reads; this fixed one-test set
# is intentionally audited separately from the heavy discovery remainder.
LATENCY = frozenset({
    'test_device_registry.RegistryTests.test_delayed_real_router_digest_succeeds_within_native_deadline',
})
MANIFEST = Path('/scratch/state/watcher-manifest.json')


def leaves(suite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from leaves(item)
        else:
            yield item


def partition(tests):
    ids = [test.id() for test in tests]
    counts = Counter(ids)
    if any(counts[name] != 1 for name in LATENCY):
        raise ValueError(f'latency ids must occur exactly once: {[(name, counts[name]) for name in LATENCY]}')
    return ids, [t for t in tests if t.id() in LATENCY], [t for t in tests if t.id() not in LATENCY]


class RecordingResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.executed = []

    def startTest(self, test):
        self.executed.append(test.id())
        super().startTest(test)


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ('latency', 'bulk'):
        raise SystemExit('expected latency or bulk')
    phase = sys.argv[1]
    suite = unittest.defaultTestLoader.discover('services/inbox-watcher', pattern='test_*.py')
    tests = list(leaves(suite))
    ids, latency, bulk = partition(tests)
    manifest = {'discovered': ids, 'latency': [t.id() for t in latency], 'bulk': [t.id() for t in bulk]}
    if phase == 'latency':
        if MANIFEST.exists():
            raise SystemExit('manifest already exists')
        MANIFEST.write_text(json.dumps(manifest))
    elif json.loads(MANIFEST.read_text()) != manifest:
        raise SystemExit('bulk discovery does not match latency manifest')
    encoded = json.dumps(manifest, sort_keys=True).encode()
    print(f'{phase} manifest sha256={hashlib.sha256(encoded).hexdigest()} total={len(ids)} latency={len(latency)} bulk={len(bulk)}', flush=True)
    selected = latency if phase == 'latency' else bulk
    result = unittest.TextTestRunner(verbosity=2, resultclass=RecordingResult).run(unittest.TestSuite(selected))
    expected = [t.id() for t in selected]
    exact = Counter(result.executed) == Counter(expected) and len(result.executed) == len(expected)
    receipt = {'phase': phase, 'expected': expected, 'executed': result.executed,
               'tests_run': result.testsRun, 'failures': len(result.failures), 'errors': len(result.errors),
               'skips': [{'id': test.id(), 'reason': reason} for test, reason in result.skipped],
               'expected_failures': len(result.expectedFailures), 'unexpected_successes': len(result.unexpectedSuccesses),
               'exact': exact, 'successful': result.wasSuccessful()}
    Path(f'/scratch/state/watcher-{phase}-receipt.json').write_text(json.dumps(receipt))
    if not exact or result.testsRun != len(expected) or not result.wasSuccessful():
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
