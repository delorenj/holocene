import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from device_credentials import load_devices

SECRET = 's' * 48


class LoadDevices(unittest.TestCase):
    def test_one_variable_per_device_folds_into_the_map(self):
        env = {'JEV_DIGEST_DEVICE_HOLOCENE_AUTO': SECRET, 'JEV_DIGEST_DEVICE_WINGMAN_PAD': 'w' * 40,
               'JEV_DIGEST_DEVICE_': 'ignored', 'JEV_DIGEST_DEVICE_EMPTY': '', 'PATH': '/usr/bin'}
        self.assertEqual(load_devices(env), {'holocene-auto': SECRET, 'wingman-pad': 'w' * 40})

    def test_json_map_still_read_and_variable_overrides_its_id(self):
        env = {'JEV_DIGEST_DEVICES': json.dumps({'legacy': 'l' * 40, 'holocene-auto': 'o' * 40}),
               'JEV_DIGEST_DEVICE_HOLOCENE_AUTO': SECRET}
        self.assertEqual(load_devices(env), {'legacy': 'l' * 40, 'holocene-auto': SECRET})
        self.assertEqual(load_devices({}), {})

    def test_short_secrets_never_count_and_bad_input_fails_closed(self):
        self.assertEqual(load_devices({'JEV_DIGEST_DEVICE_SHORT': 'tooshort'}), {})
        with self.assertRaises(ValueError):
            load_devices({'JEV_DIGEST_DEVICE_HOLOCENE_AUTO': 'op://DeLoSecrets/Holocene Auto digest device/secret'})
        with self.assertRaises(ValueError):
            load_devices({'JEV_DIGEST_DEVICES': '[]'})

    def test_defaults_to_the_process_environment(self):
        old = os.environ.get('JEV_DIGEST_DEVICE_FIXTURE_ONLY')
        os.environ['JEV_DIGEST_DEVICE_FIXTURE_ONLY'] = SECRET
        try:
            self.assertEqual(load_devices()['fixture-only'], SECRET)
        finally:
            if old is None:
                os.environ.pop('JEV_DIGEST_DEVICE_FIXTURE_ONLY')
            else:
                os.environ['JEV_DIGEST_DEVICE_FIXTURE_ONLY'] = old


class ServiceEntrypoint(unittest.TestCase):
    def run_main(self, **extra):
        env = {'PATH': os.environ['PATH'], 'HOME': os.environ['HOME'], 'PYTHONDONTWRITEBYTECODE': '1', **extra}
        return subprocess.run([sys.executable, '-B', str(HERE / 'pad_digest.py')], env=env, text=True,
                              capture_output=True, timeout=60)

    def test_refuses_without_opt_in_and_without_a_device(self):
        off = self.run_main(JEV_DIGEST_DEVICE_HOLOCENE_AUTO=SECRET)
        self.assertEqual(off.returncode, 1)
        self.assertIn('disabled', off.stderr)
        self.assertNotIn(SECRET, off.stderr + off.stdout)
        none = self.run_main(HOLOCENE_PAD_DIGEST_ENABLED='1')
        self.assertEqual(none.returncode, 1)
        self.assertIn('no devices', none.stderr)

    def test_unresolved_reference_is_not_a_credential(self):
        ref = 'op://DeLoSecrets/Holocene Auto digest device/secret'
        out = self.run_main(HOLOCENE_PAD_DIGEST_ENABLED='1', JEV_DIGEST_DEVICE_HOLOCENE_AUTO=ref)
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('unresolved', out.stderr)


if __name__ == '__main__':
    unittest.main()
