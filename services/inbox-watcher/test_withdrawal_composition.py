"""Private factory tests: no actual object I/O or configuration changes."""
import json
import tempfile
import unittest
from pathlib import Path

from withdrawal_authority import Authority
from withdrawal_composition import composition
from withdrawal_mc import McTransport


class CompositionTests(unittest.TestCase):
    def test_absent_partial_valid_and_bad_scope(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            authority = Authority.initialize(root / 'authority.db')
            authority.add_route('car', kind='car')
            authority.add_route('phone', kind='earshot')
            env = dict(HOLOC_WATCHER_AUTHORITY_DB=str(root / 'authority.db'),
                       HOLOC_WATCHER_LOCK_DIR=str(root), HOLOC_WATCHER_SCRATCH_DIR=str(root),
                       HOLOC_WATCHER_CAR_ROUTE='car', HOLOC_WATCHER_ROUTE_BUCKETS=json.dumps({'car': 'cars', 'phone': 'phones'}),
                       HOLOC_WATCHER_MC_ALIAS='fixture', HOLOC_WATCHER_MC_ENDPOINT='https://private.invalid')
            self.assertEqual(composition({}, lambda *a, **k: None, 'cars'), {})
            with self.assertRaises(ValueError): composition({'HOLOC_WATCHER_CAR_ROUTE': 'car'}, lambda *a, **k: None, 'cars')
            c = composition(env, lambda *a, **k: self.fail('unexpected I/O'), 'cars')
            self.assertIsInstance(c['withdrawal_coordinator'].transport, McTransport)
            self.assertEqual(c['withdrawal_routes'], {'cars': 'car', 'phones': 'phone'})
            self.assertEqual(c['withdrawal_coordinator'].transport.canonical_namespace('car'), 'https://private.invalid/cars')
            for change in ({'HOLOC_WATCHER_CAR_ROUTE': 'missing'},
                           {'HOLOC_WATCHER_ROUTE_BUCKETS': '{"car":"cars","phone":"cars"}'},
                           {'HOLOC_WATCHER_ROUTE_BUCKETS': '{"car":"cars","car":"phones"}'},
                           {'HOLOC_WATCHER_AUTHORITY_DB': str(root / 'missing')}):
                with self.assertRaises((ValueError, OSError)): composition({**env, **change}, lambda *a, **k: None, 'cars')


if __name__ == '__main__':
    unittest.main()
