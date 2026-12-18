import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from withdrawal_mc import McTransport, _MAX
from withdrawal_authority import Authority
from withdrawal_coordinator import Coordinator


class FakeMc:
    def __init__(self):
        self.calls = []
        self.stdout = ''
        self.rc = 0
        self.download = b'\x00\xffaudio\n'
        self.upload = None
        self.fail = False

    def __call__(self, *args, timeout):
        self.calls.append((args, timeout))
        if args[0] == 'cp' and '--attr' in args:
            path = Path(args[-2])
            self.upload = path.read_bytes()
            assert path.stat().st_mode & 0o777 == 0o600
            assert path.parent.stat().st_mode & 0o777 == 0o700
        elif args[0] == 'cp':
            path = Path(args[-1])
            assert path.parent.stat().st_mode & 0o777 == 0o700
            path.write_bytes(self.download)
        if self.fail:
            raise OSError('fake callback failure')
        return subprocess.CompletedProcess(args, self.rc, self.stdout, 'synthetic error')


def record(key='file.ogg', size=9, timestamp='2026-12-17T12:34:56.123Z', **extra):
    # Same JSON fields as s3direct._serve's LIST result.
    return dict(status='success', type='file', lastModified=timestamp,
                size=size, key=key, etag='abc', **extra)


class TransportTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.fake = FakeMc()
        self.routes = {'car': 'car-bucket', 'phone': 'phone-bucket'}
        self.t = McTransport(self.routes, self.fake, 'demo', self.root, canonical_endpoint='https://private.invalid')

    def tearDown(self):
        self.tmp.cleanup()

    def test_put_exact_argv_raw_and_route_isolation(self):
        data = b'\x00\xff\nraw'
        self.routes['car'] = 'changed-bucket'
        self.t.put('car', 'replies/file.opus', data)
        args, timeout = self.fake.calls[-1]
        self.assertEqual(args[:4], ('cp', '--quiet', '--attr', 'Content-Type=audio/ogg'))
        self.assertEqual(args[-1], 'demo/car-bucket/replies/file.opus')
        self.assertEqual(timeout, 60)
        self.assertEqual(self.fake.upload, data)
        self.assertEqual(list(self.root.iterdir()), [])
        self.t.put('phone', 'phone/a.txt', b'words')
        self.assertEqual(self.fake.calls[-1][0][3], 'Content-Type=text/plain')
        self.assertEqual(self.fake.calls[-1][0][-1], 'demo/phone-bucket/phone/a.txt')
        # HOLOC-109 adds remove(); publication itself must still never remove anything.
        self.assertFalse(any(args[0] == 'rm' for args, _ in self.fake.calls))

    def test_list_real_prefix_relative_provenance_and_absence(self):
        self.fake.stdout = '\n'.join(map(json.dumps, [record('other.ogg'), record()])) + '\n'
        self.assertEqual(self.t.list('car', 'replies/file.ogg'),
                         [{'key': 'replies/file.ogg', 'size': 9, 'last_modified': '2026-12-17T12:34:56.123Z'}])
        self.assertEqual(self.fake.calls[-1], (('ls', '--recursive', '--json', 'demo/car-bucket/replies/'), 60))
        self.fake.stdout = json.dumps(record('other.ogg')) + '\n'
        self.assertEqual(self.t.list('car', 'replies/file.ogg'), [])
        self.fake.stdout = ''
        self.assertEqual(self.t.list('phone', 'phone/file.ogg'), [])

    def test_list_rejects_wrong_malformed_duplicate_and_ambiguous(self):
        samples = [
            '{', '[]', 'null', json.dumps(record(status2=1)).replace('"success"', '"error"'),
            json.dumps({**record(), 'type': 'folder'}),
            json.dumps({**record(), 'size': True}), json.dumps({**record(), 'size': -1}),
            json.dumps({**record(), 'size': _MAX + 1}),
            json.dumps({**record(), 'lastModified': 'yesterday'}),
            json.dumps({**record(), 'lastModified': '2026-02-30T12:34:56Z'}),
            json.dumps({**record(), 'lastModified': '2026-12-17T12:34:56'}),
            json.dumps({**record(), 'key': '../file.ogg'}),
            json.dumps(record('replies/file.ogg')),
            json.dumps(record()) + '\n' + json.dumps(record()),
            '{"status":"success","status":"error","type":"file"}',
            json.dumps(record()) + '\n\n' + json.dumps(record('other.ogg')),
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                self.fake.stdout = sample
                with self.assertRaises(ValueError):
                    self.t.list('car', 'replies/file.ogg')
        self.fake.rc = 1
        with self.assertRaises(RuntimeError):
            self.t.list('car', 'replies/file.ogg')

    def test_get_exact_bytes_and_cleanup_on_all_paths(self):
        self.assertEqual(self.t.get('phone', 'phone/file.ogg'), self.fake.download)
        self.assertEqual(self.fake.calls[-1][0][:3], ('cp', '--quiet', 'demo/phone-bucket/phone/file.ogg'))
        self.assertEqual(list(self.root.iterdir()), [])
        self.fake.rc = 1
        for operation in (lambda: self.t.get('car', 'replies/file.ogg'),
                          lambda: self.t.put('car', 'replies/file.ogg', b'x')):
            with self.assertRaises(RuntimeError):
                operation()
            self.assertEqual(list(self.root.iterdir()), [])
        self.fake.rc = 0
        self.fake.fail = True
        with self.assertRaises(OSError):
            self.t.put('car', 'replies/file.ogg', b'x')
        self.assertEqual(list(self.root.iterdir()), [])

    def test_invalid_input_rejected_before_callback(self):
        for route, key in [('absent', 'replies/a.ogg'), ('car', '../a.ogg'), ('car', 'a//x.ogg'),
                           ('car', '/a.ogg'), ('car', 'a/../x.ogg'), ('car', 'a/x\\y.ogg'),
                           ('car', 'a/x\n.ogg'), ('car', 'a/' + 'x' * 256), ('car', 'x.ogg')]:
            with self.subTest(route=route, key=key), self.assertRaises(ValueError):
                self.t.get(route, key)
        for raw in (bytearray(b'x'), b'x' * (_MAX + 1)):
            with self.assertRaises(ValueError):
                self.t.put('car', 'replies/a.ogg', raw)
        with self.assertRaises(ValueError):
            self.t.put('car', 'replies/a.unknown', b'x')
        self.assertEqual(self.fake.calls, [])
        for routes, alias in [({'a': '../bucket'}, 'demo'), ({'bad/route': 'bucket'}, 'demo'),
                              ({'a': 'bucket'}, '../alias'), ({}, 'demo')]:
            with self.assertRaises(ValueError):
                McTransport(routes, self.fake, alias, self.root, canonical_endpoint='https://private.invalid')

    def test_coordinator_end_to_end_with_fake_object_io(self):
        authority = Authority.initialize(self.root / 'ledger.sqlite')
        authority.add_route('car', kind='car')
        data = b'\x00\xffaudio\n'
        self.fake.download = data
        self.fake.stdout = json.dumps(record(size=len(data))) + '\n'
        generation = Coordinator(authority, self.root, self.t).publish('car', 'replies', 'replies/file.ogg', data)
        self.assertTrue(authority.is_active(generation))
        self.assertEqual(self.fake.upload, data)
        self.assertEqual([c[0][0] for c in self.fake.calls], ['cp', 'ls', 'cp'])

    def test_mc_namespace_identity_rejects_alias_and_missing_endpoint(self):
        with self.assertRaises(TypeError):
            McTransport(self.routes, self.fake, 'demo', self.root)
        aliases = McTransport({'one': 'car-bucket', 'two': 'car-bucket', 'three': 'other-bucket'},
                              self.fake, 'different-alias', self.root, canonical_endpoint='https://private.invalid')
        self.assertEqual(aliases.canonical_namespace('one'), self.t.canonical_namespace('car'))
        self.assertEqual(aliases.canonical_namespace('one'), aliases.canonical_namespace('two'))
        self.assertNotEqual(aliases.canonical_namespace('one'), aliases.canonical_namespace('three'))

    def test_get_maximum_read_enforced(self):
        self.fake.download = b'x' * (_MAX + 1)
        with self.assertRaises(ValueError):
            self.t.get('car', 'replies/file.ogg')
        self.assertEqual(list(self.root.iterdir()), [])


class ScriptedMc(FakeMc):
    """LIST answers in order (present/absent), and a scripted rm return code."""
    def __init__(self, listings, rm_rc=0, rm_error=None):
        super().__init__()
        self.listings = list(listings)
        self.rm_rc = rm_rc
        self.rm_error = rm_error

    def __call__(self, *args, timeout):
        self.calls.append((args, timeout))
        if args[0] == 'ls':
            present = self.listings.pop(0)
            out = (json.dumps(record()) + '\n') if present else json.dumps(record('other.ogg')) + '\n'
            return subprocess.CompletedProcess(args, 0, out, '')
        if args[0] == 'rm':
            if self.rm_error is not None:
                raise self.rm_error
            return subprocess.CompletedProcess(args, self.rm_rc, '', 'mc: <ERROR> Object does not exist.')
        raise AssertionError(f'unexpected mc call {args}')


class RemoveTests(unittest.TestCase):
    """HOLOC-109: idempotent, exact, bounded single-object removal."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def transport(self, fake):
        return McTransport({'car': 'car-bucket'}, fake, 'demo', self.root, canonical_endpoint='https://private.invalid')

    def test_present_object_removed_with_exact_argv_and_confirmed_absent(self):
        fake = ScriptedMc([True, False])
        self.assertTrue(self.transport(fake).remove('car', 'replies/file.ogg'))
        self.assertEqual([c[0] for c in fake.calls], [
            ('ls', '--recursive', '--json', 'demo/car-bucket/replies/'),
            ('rm', '--quiet', 'demo/car-bucket/replies/file.ogg'),
            ('ls', '--recursive', '--json', 'demo/car-bucket/replies/')])
        self.assertTrue(all(timeout == 20 for _, timeout in fake.calls))
        self.assertFalse(any('--recursive' in args or '--force' in args for args, _ in fake.calls if args[0] == 'rm'))

    def test_already_absent_object_is_success_without_rm(self):
        fake = ScriptedMc([False])
        self.assertFalse(self.transport(fake).remove('car', 'replies/file.ogg'))
        self.assertEqual([c[0][0] for c in fake.calls], ['ls'])

    def test_rm_error_for_vanished_object_is_success(self):
        # Another remover (or a retry after a crash) won the race: mc reports an error, LIST proves absence.
        fake = ScriptedMc([True, False], rm_rc=1)
        self.assertTrue(self.transport(fake).remove('car', 'replies/file.ogg'))

    def test_still_listed_or_transport_failure_raises_for_retry(self):
        for fake in (ScriptedMc([True, True]), ScriptedMc([True, True], rm_rc=1),
                     ScriptedMc([True], rm_error=subprocess.TimeoutExpired('mc', 20))):
            with self.subTest(calls=fake.listings, rc=fake.rm_rc), self.assertRaises(Exception):
                self.transport(fake).remove('car', 'replies/file.ogg')
        failing = FakeMc()
        failing.rc = 1
        with self.assertRaises(RuntimeError):
            self.transport(failing).remove('car', 'replies/file.ogg')
        self.assertFalse(any(args[0] == 'rm' for args, _ in failing.calls))

    def test_prefix_or_invalid_key_never_reaches_callback(self):
        fake = ScriptedMc([])
        for route, key in [('car', 'replies/'), ('car', 'replies'), ('car', '../x.ogg'), ('absent', 'replies/x.ogg'),
                           ('car', 'replies//x.ogg')]:
            with self.subTest(route=route, key=key), self.assertRaises(ValueError):
                self.transport(fake).remove(route, key)
        self.assertEqual(fake.calls, [])


if __name__ == '__main__':
    unittest.main()
