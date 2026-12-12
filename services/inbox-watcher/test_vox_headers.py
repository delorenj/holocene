"""vox_headers keeps only a key that resolved (2026-12-12 boot race).

At boot the watcher started before the vault did; the first `op read` failed, the
failure was cached, and every spoken reply 401'd until the watcher was restarted.
"""
import os
import subprocess
import unittest
from unittest.mock import patch

import memo_common as mc


def _done(code, out=""):
    return subprocess.CompletedProcess(args=["op"], returncode=code, stdout=out, stderr="")


class VoxHeadersTest(unittest.TestCase):
    def setUp(self):
        mc._VOX_KEY.clear()
        self.addCleanup(mc._VOX_KEY.clear)
        env = {k: v for k, v in os.environ.items() if k != "VOX_API_KEY"}
        env["VOX_API_KEY_REF"] = "op://Vault/item/field"
        patcher = patch.dict(os.environ, env, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_failed_read_is_tried_again(self):
        with patch.object(mc.subprocess, "run", side_effect=[_done(1), _done(0, "k3y")]) as run:
            self.assertEqual(mc.vox_headers(), {})
            self.assertEqual(mc.vox_headers(), {"Authorization": "Bearer k3y", "X-API-Key": "k3y"})
        self.assertEqual(run.call_count, 2)

    def test_resolved_key_is_read_once(self):
        with patch.object(mc.subprocess, "run", return_value=_done(0, "k3y")) as run:
            mc.vox_headers()
            self.assertEqual(mc.vox_headers()["X-API-Key"], "k3y")
        self.assertEqual(run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
