"""Partition invariants for the private watcher gate; no service access."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('private_gate_discovery', Path(__file__).with_name('private-gate-discovery.py'))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class Partition(unittest.TestCase):
    def sample(self, name):
        return type('Sample', (), {'id': lambda self: name})()

    def test_exact_partition_keeps_every_discovered_test_once(self):
        latency_id = next(iter(gate.LATENCY))
        tests = [self.sample('other.one'), self.sample(latency_id), self.sample('other.two')]
        ids, fast, bulk = gate.partition(tests)
        self.assertEqual(ids, ['other.one', latency_id, 'other.two'])
        self.assertEqual([t.id() for t in fast], [latency_id])
        self.assertEqual([t.id() for t in bulk], ['other.one', 'other.two'])
        self.assertEqual(sorted(ids), sorted(t.id() for t in fast + bulk))

    def test_repeated_bulk_ids_are_preserved_as_discovery_occurrences(self):
        name = next(iter(gate.LATENCY))
        ids, fast, bulk = gate.partition([self.sample('other'), self.sample(name), self.sample('other')])
        self.assertEqual(ids.count('other'), 2)
        self.assertEqual([t.id() for t in bulk], ['other', 'other'])
        self.assertEqual([t.id() for t in fast], [name])

    def test_missing_or_duplicate_latency_id_fails_closed(self):
        name = next(iter(gate.LATENCY))
        with self.assertRaises(ValueError):
            gate.partition([self.sample('other')])
        with self.assertRaises(ValueError):
            gate.partition([self.sample(name), self.sample(name)])
