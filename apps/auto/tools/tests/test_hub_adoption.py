"""Hermetic adapter tests. Fake signing tools here are NOT APK or device proof."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[4]
AUTHORITY = "apps/auto/app/build.gradle.kts"
HOOK = "apps/auto/tools/hub-version.mjs"
EXPORT = "apps/auto/tools/build_hub_apk.py"


def snapshot(root):
    return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}


class VersionHookTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="holoc82-version-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in [AUTHORITY, HOOK, "package.json", ".mise/version-files.conf"]:
            dest = self.root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        (self.root / "bin").mkdir()
        trap = self.root / "bin/git"
        trap.write_text('#!/bin/sh\nprintf invoked > "$GIT_TRAP"\nexit 99\n')
        trap.chmod(0o755)
        self.env = {**os.environ, "PATH": f"{self.root}/bin:{os.environ['PATH']}", "GIT_TRAP": str(self.root / "git-invoked")}

    def run_hook(self, *args):
        node = shutil.which("node")
        assert node is not None, "node is required for the version hook"
        return subprocess.run([node, HOOK, *args], cwd=self.root, env=self.env,
                              text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def test_read_is_exact_final_line_json_and_changes_nothing(self):
        before = snapshot(self.root)
        result = self.run_hook()
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual({"version": "0.2.11", "android_code": 13}, json.loads(result.stdout.splitlines()[-1]))
        self.assertEqual(before, snapshot(self.root))

    def test_every_increment_changes_exact_auto_file_and_never_git_or_web(self):
        for increment, expected in [("patch", "0.2.12"), ("minor", "0.3.0"), ("major", "1.0.0")]:
            with self.subTest(increment=increment):
                shutil.copyfile(ROOT / AUTHORITY, self.root / AUTHORITY)
                before = snapshot(self.root)
                result = self.run_hook("bump", increment)
                self.assertEqual(0, result.returncode, result.stderr)
                data = json.loads(result.stdout.splitlines()[-1])
                self.assertEqual({"version": expected, "android_code": 14, "files": [AUTHORITY]}, data)
                after = snapshot(self.root)
                self.assertEqual(data["files"], [p for p in after if after[p] != before.get(p)])
                self.assertEqual({"version": expected, "android_code": 14}, json.loads(self.run_hook().stdout))

    def test_repeated_bumps_increase_code(self):
        for code in range(14, 17):
            data = json.loads(self.run_hook("bump", "patch").stdout)
            self.assertEqual(code, data["android_code"])
        self.assertFalse((self.root / "git-invoked").exists())

    def test_invalid_args_and_suffix_refuse_without_mutation(self):
        for args in [("bump",), ("bump", "other"), ("patch",), ("bump", "patch", "extra")]:
            before = snapshot(self.root)
            self.assertNotEqual(0, self.run_hook(*args).returncode)
            self.assertEqual(before, snapshot(self.root))
        path = self.root / AUTHORITY
        path.write_text(path.read_text().replace('versionName = "0.2.11"', 'versionName = "0.2.11-internal"'))
        for args in [(), ("bump", "patch")]:
            before = snapshot(self.root)
            self.assertNotEqual(0, self.run_hook(*args).returncode)
            self.assertEqual(before, snapshot(self.root))

    def test_code_overflow_and_duplicate_authority_refuse(self):
        path = self.root / AUTHORITY
        path.write_text(path.read_text().replace("versionCode = 13", "versionCode = 2100000000"))
        before = snapshot(self.root)
        self.assertNotEqual(0, self.run_hook("bump", "patch").returncode)
        self.assertEqual(before, snapshot(self.root))
        path.write_text(path.read_text() + '\nversionName = "1.2.3"\n')
        self.assertNotEqual(0, self.run_hook().returncode)


class AdapterTests(unittest.TestCase):
    def test_web_workflow_preserves_original_except_name_and_self_path(self):
        # Kept as the original git blob, not a hand-maintained workflow snapshot.
        original = subprocess.check_output(["git", "show", "8afae6bce30ba01a3b4853d84df3ed6951ed7f90:.github/workflows/deploy.yml"], cwd=ROOT, text=True)
        expected = original.replace("name: Deploy\n\n", "name: Deploy Web/API\n").replace('".github/workflows/deploy.yml"', '".github/workflows/deploy-web.yml"')
        expected = expected.replace('            $deps && api=true && web=true',
                                    '            # A workflow migration/change must exercise both existing live checks.\n'
                                    r"            has '^\.github/workflows/deploy-web\.yml$' && api=true && web=true" + '\n'
                                    '            $deps && api=true && web=true')
        self.assertEqual(expected, (ROOT / ".github/workflows/deploy-web.yml").read_text())

    def test_manifest_has_only_repo_root_apk_contract(self):
        manifest = json.loads((ROOT / "tools/ci/mobile-deploy.json").read_text())
        self.assertEqual({"schema", "project", "version", "android"}, set(manifest))
        self.assertEqual(2, manifest["schema"])
        self.assertEqual({"slug": "holocene-auto", "name": "Holocene Auto"}, manifest["project"])
        self.assertEqual({"read": "node " + HOOK, "bump": "node " + HOOK + " bump"}, manifest["version"])
        self.assertEqual({"package", "export", "artifact", "signer_sha256"}, set(manifest["android"]))
        self.assertEqual("io.automaticai.holocene", manifest["android"]["package"])
        self.assertEqual("mise run auto:hub-apk", manifest["android"]["export"])
        self.assertEqual("apps/auto/app/build/outputs/apk/release/app-release.apk", manifest["android"]["artifact"])
        self.assertRegex(manifest["android"]["signer_sha256"], r"^[a-f0-9]{64}$")
        import hashlib
        self.assertEqual("85454ab91739185c03893265ea18db8a10c0d8a8a95b98bd4cc0b73de58f9bd0",
                         hashlib.sha256((ROOT / ".github/workflows/deploy.yml").read_bytes()).hexdigest())

    def test_only_canonical_workflow_references_hub(self):
        found = [p.name for p in (ROOT / ".github/workflows").iterdir()
                 if p.suffix in [".yml", ".yaml"] and "delorenj/mobile-deploy-hub/" in p.read_text()]
        self.assertEqual(["deploy.yml"], found)
        self.assertIn("mobile-deploy.yml@v1", (ROOT / ".github/workflows/deploy.yml").read_text())

    def test_mise_front_doors_forward_defaults_and_flags_without_real_dispatch(self):
        with tempfile.TemporaryDirectory(prefix="holoc82-routing-") as temp:
            root = Path(temp)
            (root / ".github/workflows").mkdir(parents=True)
            shutil.copyfile(ROOT / ".github/workflows/deploy.yml", root / ".github/workflows/deploy.yml")
            # Drop local enter hooks/env materialization: exercise only the real tasks under test.
            tasks = tomllib.loads((ROOT / "mise.toml").read_text())["tasks"]
            selected = ["deploy", "ship"]
            (root / "mise.toml").write_text("\n".join(
                f'[tasks."{name}"]\nusage = \'\'\'\n{tasks[name]["usage"]}\n\'\'\'\nrun = \'\'\'\n{tasks[name]["run"]}\n\'\'\'\n'
                for name in selected))
            (root / "bin").mkdir()
            gh = root / "bin/gh"
            gh.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$ROUTE_GH"\nprintf \'%s\\n\' \'console.log(JSON.stringify(process.argv.slice(2)))\'\n')
            gh.chmod(0o755)
            env = {**os.environ, "PATH": f"{root}/bin:{os.environ['PATH']}", "ROUTE_GH": str(root / "gh-calls"), "MISE_TRUSTED_CONFIG_PATHS": str(root), "MISE_YES": "1", "MISE_ENV_FILE": ""}
            for task, flags, want in [("deploy", [], ["--dry-run", "true", "--bump", "", "--platform", "both"]),
                                       ("deploy", ["--bump", "minor", "--platform", "android"], ["--dry-run", "true", "--bump", "minor", "--platform", "android"]),
                                       ("ship", [], ["ship", "--bump", "", "--metered", "auto", "--abandon", ""])]:
                result = subprocess.run(["mise", "run", task, *flags], cwd=root, env=env, text=True, capture_output=True)
                self.assertEqual(0, result.returncode, result.stderr)
                argv = json.loads(result.stdout.splitlines()[-1])
                self.assertEqual(want, argv[:len(want)])
                self.assertEqual(["--hub-ref", "v1"], argv[-2:])
            calls = (root / "gh-calls").read_text().splitlines()
            self.assertEqual(3, len(calls))
            self.assertTrue(all("contents/tools/deploy.mjs?ref=v1" in call for call in calls))
            self.assertTrue(all(call.startswith("api ") for call in calls))

    def test_preserved_web_and_debug_tasks_and_retired_bundle(self):
        tasks = tomllib.loads((ROOT / "mise.toml").read_text())["tasks"]
        for name, arg in [("deploy:web-api", "all"), ("deploy:web", "web"), ("deploy:api", "api")]:
            self.assertTrue(tasks[name]["run"].endswith("deploy.sh' " + arg))
        for name in ["version:bump", "version:sync", "auto:dev", "pad:dev", "auto:install-honda"]:
            self.assertIn(name, tasks)
        result = subprocess.run(["bash", "apps/auto/tools/build_release_bundle.sh"], cwd=ROOT, text=True, capture_output=True)
        self.assertEqual(2, result.returncode)
        self.assertIn("mobile-deploy-hub", result.stderr)

    def test_vault_never_falls_back_to_frozen_op(self):
        spec = importlib.util.spec_from_file_location("hub_apk_vault", ROOT / EXPORT)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for binary in [None, "/usr/bin/op"]:
            with patch.object(module.shutil, "which", return_value=binary), patch.object(module.subprocess, "run") as run:
                with self.assertRaises(RuntimeError): module.vault("read", "fixture")
                run.assert_not_called()

    def test_signing_adapter_redacts_and_cleans_keystore_on_success_and_failure(self):
        spec = importlib.util.spec_from_file_location("hub_apk", ROOT / EXPORT)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for code in [0, 1]:
            with self.subTest(gradle_exit=code), tempfile.TemporaryDirectory(prefix="holoc82-signing-") as temp:
                root = Path(temp)
                artifact = root / module.ARTIFACT
                artifact.parent.mkdir(parents=True)
                artifact.write_bytes(b"explicit fake APK fixture, not real build evidence")
                keystores = []
                def vault(*args):
                    if args[0] == "item":
                        return json.dumps({"fields": [{"label": "key_alias", "value": "fixture-alias"}], "files": [{"name": "keystore"}]}).encode()
                    if "--out-file" in args:
                        p = Path(args[args.index("--out-file") + 1]); p.write_bytes(b"fixture keystore"); keystores.append(p)
                        return b""
                    return b"fixture-password-for-redaction"
                def run(argv, **kwargs):
                    if argv[0] == "./gradlew":
                        self.assertEqual(["assembleRelease", "--no-daemon", "--console=plain"], argv[1:])
                        self.assertEqual(0o600, keystores[0].stat().st_mode & 0o777)
                        self.assertNotIn("fixture-password-for-redaction", " ".join(argv))
                        return subprocess.CompletedProcess(argv, code, stdout=b"sign --ks-pass pass:fixture-password-for-redaction\n")
                    self.assertTrue(argv[0].endswith("apksigner"))
                    return subprocess.CompletedProcess(argv, 0)
                def check_output(argv, **kwargs):
                    if argv[0] == "node": return b'{"version":"0.2.11","android_code":13}'
                    return "package: name='io.automaticai.holocene' versionCode='13' versionName='0.2.11'\n"
                import io
                output = io.StringIO()
                with patch.object(module, "ROOT", root), patch.object(module, "AUTO", root), patch.object(module, "vault", side_effect=vault), patch.object(module.subprocess, "run", side_effect=run), patch.object(module.subprocess, "check_output", side_effect=check_output), patch.object(module.sys, "argv", [EXPORT]), patch.object(module.sys, "stdout", output):
                    if code:
                        with self.assertRaises(RuntimeError): module.build()
                    else: module.build()
                self.assertNotIn("fixture-password-for-redaction", output.getvalue())
                self.assertIn("[REDACTED]", output.getvalue())
                self.assertFalse(keystores[0].exists())
                self.assertFalse(keystores[0].parent.exists())


if __name__ == "__main__":
    unittest.main()
