"""Hermetic adapter tests. Fake signing tools here are NOT APK or device proof."""
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import tempfile
import tomllib
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[4]
AUTHORITY = "apps/auto/app/build.gradle.kts"
HOOK = "apps/auto/tools/hub-version.mjs"
EXPORT = "apps/auto/tools/build_hub_apk.py"


DEVICE_SECRET = "fixture-device-secret-" + "d" * 30  # hermetic fake; never a real credential


def snapshot(root):
    return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def _alive(pid):
    """True while pid exists and is not a zombie awaiting its reaper."""
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except (OSError, IndexError):
        return False


def _group_members(pgid):
    members = []
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit():
            try:
                fields = (entry / "stat").read_text().rsplit(")", 1)[1].split()
            except (OSError, IndexError):
                continue
            if int(fields[2]) == pgid and fields[0] != "Z":
                members.append(int(entry.name))
    return members


def _export_fixture(root, password, gradlew_body):
    """Private checkout copy, fake op and fake gradlew, plus a private TMPDIR so
    leftover checks never glob the shared temp dir."""
    import time
    (root / "apps/auto/tools").mkdir(parents=True)
    shutil.copyfile(ROOT / "apps/auto/tools/build_hub_apk.py", root / "apps/auto/tools/build_hub_apk.py")
    shutil.copyfile(ROOT / "apps/auto/tools/hub-version.mjs", root / "apps/auto/tools/hub-version.mjs")
    (root / "apps/auto/app").mkdir(parents=True)
    (root / "apps/auto/app/build.gradle.kts").write_text((ROOT / AUTHORITY).read_text())
    bindir = root / "bin"
    bindir.mkdir()
    op = bindir / "op"
    op.write_text(
        "#!/bin/sh\n"
        "case \"$1\" in\n"
        "  item) printf '%s' '{\"fields\":[{\"label\":\"key_alias\",\"value\":\"fixture-alias\"}],\"files\":[{\"name\":\"keystore\"}]}';;\n"
        "  read)\n"
        f"    if [ \"$2\" = \"--out-file\" ]; then printf 'fixture keystore bytes' > \"$3\";\n"
        f"    elif [ \"$3\" = \"op://DeLoSecrets/Holocene Auto digest device/secret\" ]; then printf '{DEVICE_SECRET}';\n"
        f"    else printf '{password}'; fi;;\n"
        "esac\n"
    )
    op.chmod(0o755)
    gradlew = root / "apps/auto/gradlew"
    gradlew.write_text("#!/bin/sh\n" + gradlew_body)
    gradlew.chmod(0o755)
    tmp = root / "tmp"
    tmp.mkdir()
    env = {**os.environ, "PATH": f"{bindir}:{os.environ['PATH']}", "TMPDIR": str(tmp), "FIXTURE": str(root)}
    return env, tmp


def _wait_for(predicate, timeout=30):
    import time
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return False


class VersionHookTests(unittest.TestCase):
    """Transition-based tests: they read the starting values at test time, so
    they keep holding after every legitimate hub version bump. Nothing here
    pins current numbers."""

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

    def reset_authority(self):
        # The checked-in authority is the starting state; the exact numbers are
        # whatever the current release is, never literals baked into the test.
        shutil.copyfile(ROOT / AUTHORITY, self.root / AUTHORITY)

    def read_start(self):
        result = self.run_hook()
        self.assertEqual(0, result.returncode, result.stderr)
        return json.loads(result.stdout.splitlines()[-1])

    def expected_bump(self, start, increment):
        major, minor, patch = map(int, start["version"].split("."))
        if increment == "major":
            return f"{major + 1}.0.0"
        if increment == "minor":
            return f"{major}.{minor + 1}.0"
        return f"{major}.{minor}.{patch + 1}"

    def test_read_is_exact_final_line_json_and_changes_nothing(self):
        before = snapshot(self.root)
        result = self.run_hook()
        self.assertEqual(0, result.returncode, result.stderr)
        start = self.read_start()
        self.assertEqual({"version": start["version"], "android_code": start["android_code"]},
                         json.loads(result.stdout.splitlines()[-1]))
        self.assertEqual(before, snapshot(self.root))

    def test_every_increment_changes_exact_auto_file_and_never_git_or_web(self):
        for increment in ["patch", "minor", "major"]:
            with self.subTest(increment=increment):
                self.reset_authority()
                start = self.read_start()
                before = snapshot(self.root)
                result = self.run_hook("bump", increment)
                self.assertEqual(0, result.returncode, result.stderr)
                data = json.loads(result.stdout.splitlines()[-1])
                self.assertEqual(self.expected_bump(start, increment), data["version"])
                self.assertEqual(start["android_code"] + 1, data["android_code"])
                self.assertEqual([AUTHORITY], data["files"])
                after = snapshot(self.root)
                self.assertEqual(data["files"], [p for p in after if after[p] != before.get(p)])
                self.assertEqual({"version": data["version"], "android_code": data["android_code"]},
                                 json.loads(self.run_hook().stdout))
                self.assertFalse((self.root / "git-invoked").exists())
                self.assertEqual(before["package.json"], after["package.json"])

    def test_repeated_bumps_increase_code(self):
        start = self.read_start()
        for offset in range(1, 4):
            data = json.loads(self.run_hook("bump", "patch").stdout)
            self.assertEqual(start["android_code"] + offset, data["android_code"])
        self.assertFalse((self.root / "git-invoked").exists())

    def test_invalid_args_and_suffix_refuse_without_mutation(self):
        for args in [("bump",), ("bump", "other"), ("patch",), ("bump", "patch", "extra")]:
            before = snapshot(self.root)
            self.assertNotEqual(0, self.run_hook(*args).returncode)
            self.assertEqual(before, snapshot(self.root))
        path = self.root / AUTHORITY
        current = self.read_start()["version"]
        path.write_text(path.read_text().replace(f'versionName = "{current}"', f'versionName = "{current}-internal"'))
        for args in [(), ("bump", "patch")]:
            before = snapshot(self.root)
            self.assertNotEqual(0, self.run_hook(*args).returncode)
            self.assertEqual(before, snapshot(self.root))

    def test_code_overflow_and_duplicate_authority_refuse(self):
        path = self.root / AUTHORITY
        current_code = self.read_start()["android_code"]
        path.write_text(path.read_text().replace(f"versionCode = {current_code}", "versionCode = 2100000000"))
        before = snapshot(self.root)
        self.assertNotEqual(0, self.run_hook("bump", "patch").returncode)
        self.assertEqual(before, snapshot(self.root))
        self.reset_authority()
        path.write_text(path.read_text() + '\nversionName = "1.2.3"\n')
        self.assertNotEqual(0, self.run_hook().returncode)

    def test_current_authority_survives_a_simulated_hub_patch_bump(self):
        # Simulate the hub's first real bump in a private fixture, then re-run
        # the whole transition suite against the post-bump authority. This is
        # the regression that pinned-numbers tests fail after a legitimate bump.
        start = self.read_start()
        result = self.run_hook("bump", "patch")
        self.assertEqual(0, result.returncode, result.stderr)
        bumped = json.loads(result.stdout.splitlines()[-1])
        self.assertEqual(self.expected_bump(start, "patch"), bumped["version"])
        self.assertEqual(start["android_code"] + 1, bumped["android_code"])
        # Post-bump read still reports the new authority exactly.
        reread = json.loads(self.run_hook().stdout)
        self.assertEqual(bumped["version"], reread["version"])
        self.assertEqual(bumped["android_code"], reread["android_code"])
        # A further bump keeps transitioning from the new baseline.
        result = self.run_hook("bump", "patch")
        self.assertEqual(0, result.returncode, result.stderr)
        again = json.loads(result.stdout.splitlines()[-1])
        self.assertEqual(self.expected_bump(bumped, "patch"), again["version"])
        self.assertEqual(bumped["android_code"] + 1, again["android_code"])

    def test_current_checkout_authority_is_valid_semver_without_pinning(self):
        result = subprocess.run(["node", HOOK], cwd=ROOT, text=True, capture_output=True)
        self.assertEqual(0, result.returncode, result.stderr)
        data = json.loads(result.stdout.splitlines()[-1])
        self.assertRegex(data["version"], r"^[0-9]+\.[0-9]+\.[0-9]+$")
        self.assertGreater(data["android_code"], 0)


RETIRED_VERSION_TASKS = ["version:bump", "version:bump-patch", "version:bump-minor", "version:bump-major", "version:sync"]
# The task text the hub's conformance scan (tools/conformance.mjs taskPatterns) reports as a way around the hub.
OUT_OF_HUB_TASK_TEXT = re.compile(r"versioning\.sh'?\s+(bump|sync|set)\b|\bversion:bump|\bversion:sync|npm\s+version\s|\bgit\s+tag\b|refs/tags/|--tags")


class VersionSurfaceRetirementTests(unittest.TestCase):
    """HOLOC-85: the web version-mutation interface is retired. Its task names stay
    only as refusing tombstones because the parent 33GOD mise.toml defines tasks
    under the same names, which mise inherits into this repo."""

    def test_retired_names_are_refusing_tombstones_with_no_alias_or_script(self):
        tasks = tomllib.loads((ROOT / "mise.toml").read_text())["tasks"]
        for name in RETIRED_VERSION_TASKS:
            with self.subTest(task=name):
                task = tasks[name]
                self.assertEqual({"description", "run"}, set(task))
                self.assertTrue(task["description"].startswith("Retired: refuses (HOLOC-85)"))
                self.assertRegex(task["run"], r"^echo '[^']*' >&2; exit 2$")
                self.assertNotIn("versioning.sh", task["run"])
                self.assertIsNone(OUT_OF_HUB_TASK_TEXT.search(task["run"]))
        # No task, retired or not, aliases or runs a version mutation.
        for name, task in tasks.items():
            with self.subTest(task=name):
                self.assertNotIn("alias", task)
                self.assertIsNone(OUT_OF_HUB_TASK_TEXT.search(json.dumps(task)))
        self.assertNotIn("# >>> mise-versioning >>>", (ROOT / "mise.toml").read_text())

    def test_read_only_version_tasks_and_hub_front_doors_are_kept(self):
        tasks = tomllib.loads((ROOT / "mise.toml").read_text())["tasks"]
        self.assertEqual("{{config_root}}/.mise/scripts/versioning.sh current", tasks["version"]["run"])
        self.assertEqual("{{config_root}}/.mise/scripts/versioning.sh check", tasks["version:check"]["run"])
        for name in ["deploy", "ship", "deploy:web-api", "deploy:api", "deploy:web"]:
            self.assertIn(name, tasks)
        self.assertIn("node \"$tool/deploy.mjs\" --dry-run", tasks["deploy"]["run"])
        self.assertIn("node \"$tool/deploy.mjs\" ship", tasks["ship"]["run"])

    def test_versioning_script_has_no_write_or_tag_path(self):
        script = (ROOT / ".mise/scripts/versioning.sh").read_text()
        for needle in ["write_version", "write_all", "cmd_bump", "cmd_sync", "cmd_set", "bump_semver",
                       "git -C \"$REPO_ROOT\" tag", "jq --indent", "sed -i", "mv \"$tmp\""]:
            self.assertNotIn(needle, script)
        self.assertIn("current|cur) cmd_current", script)
        self.assertIn("check)       cmd_check", script)
        self.assertIn("files)       cmd_files", script)

    def test_tombstones_shadow_inherited_parent_mutations_in_a_mise_fixture(self):
        # A scratch parent defines the five names (and the patch alias) as tasks that
        # would mutate; the child carries this repo's real version tasks. Every retired
        # name must refuse with exit 2 and never reach the parent; version/check still read.
        tasks = tomllib.loads((ROOT / "mise.toml").read_text())["tasks"]
        with tempfile.TemporaryDirectory(prefix="holoc85-tombstone-") as temp:
            base = Path(temp)
            child = base / "parent/child"
            (child / ".mise/scripts").mkdir(parents=True)
            sentinel = base / "parent-mutation-ran"
            (base / "parent/mise.toml").write_text(
                '[tasks."version:bump"]\nalias = "version:bump-patch"\nrun = "touch ' + str(sentinel) + '"\n'
                + "".join(f'[tasks."{name}"]\nrun = "touch {sentinel}"\n' for name in ["version:bump-minor", "version:bump-major", "version:sync"]))
            keep = ["version", "version:check", *[n for n in RETIRED_VERSION_TASKS]]
            (child / "mise.toml").write_text("\n".join(
                f'[tasks."{name}"]\ndescription = {json.dumps(tasks[name]["description"])}\nrun = {json.dumps(tasks[name]["run"])}\n'
                for name in keep))
            shutil.copyfile(ROOT / ".mise/scripts/versioning.sh", child / ".mise/scripts/versioning.sh")
            (child / ".mise/scripts/versioning.sh").chmod(0o755)
            shutil.copyfile(ROOT / ".mise/version-files.conf", child / ".mise/version-files.conf")
            shutil.copyfile(ROOT / "package.json", child / "package.json")
            # Its own repo root, wherever TMPDIR sits (the script resolves the manifest from the git top level).
            subprocess.run(["git", "init", "-q"], cwd=child, check=True)
            env = {**os.environ, "MISE_TRUSTED_CONFIG_PATHS": str(base), "MISE_YES": "1", "MISE_ENV_FILE": ""}
            before = snapshot(child)
            for name in RETIRED_VERSION_TASKS:
                with self.subTest(task=name):
                    result = subprocess.run(["mise", "run", name], cwd=child, env=env, text=True, capture_output=True)
                    self.assertEqual(2, result.returncode, result.stderr)
                    self.assertIn("Refused: retired (HOLOC-85)", result.stderr)
                    self.assertFalse(sentinel.exists())
            version = json.loads((ROOT / "package.json").read_text())["version"]
            current = subprocess.run(["mise", "run", "version"], cwd=child, env=env, text=True, capture_output=True)
            self.assertEqual(0, current.returncode, current.stderr)
            self.assertEqual(f"v{version}", current.stdout.strip().splitlines()[-1])
            check = subprocess.run(["mise", "run", "version:check"], cwd=child, env=env, text=True, capture_output=True)
            self.assertEqual(0, check.returncode, check.stderr)
            self.assertEqual(before, snapshot(child))
            self.assertFalse(sentinel.exists())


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
        for name in ["version", "version:check", "auto:dev", "pad:dev", "auto:install-honda"]:
            self.assertIn(name, tasks)
        result = subprocess.run(["bash", "apps/auto/tools/build_release_bundle.sh"], cwd=ROOT, text=True, capture_output=True)
        self.assertEqual(2, result.returncode)
        self.assertIn("mobile-deploy-hub", result.stderr)

    def test_web_versioning_owns_no_tags_after_an_auto_hub_tag(self):
        # The web versioning manifest must never read or create v* tags: Auto hub
        # releases own that namespace. HOLOC-85 made the script read-only, so with a
        # fake Auto tag v0.2.12 present in a private git fixture, web `current` and
        # `check` read only package.json, and every retired mutation command refuses
        # without touching files or tags. Runs against the real package.json version
        # and private versions, so no pinned number can turn this gate red.
        for forced in [None, "0.3.4", "9.9.9"]:
            with self.subTest(web_version=forced), tempfile.TemporaryDirectory(prefix="holoc82-webtag-") as temp:
                root = Path(temp)
                (root / ".mise/scripts").mkdir(parents=True)
                shutil.copyfile(ROOT / ".mise/scripts/versioning.sh", root / ".mise/scripts/versioning.sh")
                shutil.copyfile(ROOT / ".mise/version-files.conf", root / ".mise/version-files.conf")
                shutil.copyfile(ROOT / "package.json", root / "package.json")
                if forced is not None:
                    pkg = json.loads((root / "package.json").read_text())
                    pkg["version"] = forced
                    (root / "package.json").write_text(json.dumps(pkg, indent=2) + "\n")
                subprocess.run(["git", "init", "-q"], cwd=root, check=True)
                git = ["git", "-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture"]
                subprocess.run([*git, "add", "."], cwd=root, check=True)
                subprocess.run([*git, "commit", "-qm", "fixture"], cwd=root, check=True)
                # Fake Auto hub release tag in the namespace web must not adopt.
                subprocess.run([*git, "tag", "-a", "v0.2.12", "-m", "v0.2.12"], cwd=root, check=True)
                entries = [line for line in (root / ".mise/version-files.conf").read_text().splitlines()
                           if line.strip() and not line.strip().startswith("#")]
                self.assertFalse(any(line.split()[0] == "gittag" for line in entries))
                start_version = json.loads((root / "package.json").read_text())["version"]
                if forced is not None:
                    self.assertEqual(forced, start_version)
                before = snapshot(root)
                before_tags = subprocess.check_output(["git", "tag", "--list"], cwd=root, text=True)
                current = subprocess.run(["bash", ".mise/scripts/versioning.sh", "current"], cwd=root, text=True, capture_output=True)
                self.assertEqual(0, current.returncode, current.stderr)
                self.assertEqual(f"v{start_version}", current.stdout.strip())
                check = subprocess.run(["bash", ".mise/scripts/versioning.sh", "check"], cwd=root, text=True, capture_output=True)
                self.assertEqual(0, check.returncode, check.stderr)
                for args in [["bump", "patch"], ["bump", "minor"], ["bump", "major"], ["sync"], ["set", "9.9.10"]]:
                    result = subprocess.run(["bash", ".mise/scripts/versioning.sh", *args], cwd=root, text=True, capture_output=True)
                    self.assertNotEqual(0, result.returncode, args)
                    self.assertIn("mobile-deploy-hub", result.stderr)
                self.assertEqual(before, snapshot(root))
                after_tags = subprocess.check_output(["git", "tag", "--list"], cwd=root, text=True)
                self.assertEqual(before_tags, after_tags)
                self.assertEqual(["v0.2.12"], after_tags.split())

    def test_vault_never_falls_back_to_frozen_op(self):
        spec = importlib.util.spec_from_file_location("hub_apk_vault", ROOT / EXPORT)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        for binary in [None, "/usr/bin/op"]:
            with patch.object(module.shutil, "which", return_value=binary), patch.object(module.subprocess, "run") as run:
                with self.assertRaises(RuntimeError): module.vault("read", "fixture")
                run.assert_not_called()

    def test_signing_adapter_redacts_and_cleans_keystore_and_gradle_home_on_success_and_failure(self):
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
                gradle_homes = []
                def vault(*args):
                    if args[0] == "item":
                        return json.dumps({"fields": [{"label": "key_alias", "value": "fixture-alias"}], "files": [{"name": "keystore"}]}).encode()
                    if "--out-file" in args:
                        p = Path(args[args.index("--out-file") + 1]); p.write_bytes(b"fixture keystore"); keystores.append(p)
                        return b""
                    if args[-1] == module.DEVICE_REF:
                        return DEVICE_SECRET.encode()
                    return b"fixture-password-for-redaction"
                real_popen = subprocess.Popen
                def fake_popen(argv, **kwargs):
                    # The adapter invokes a Popen itself (the patched call); what
                    # matters here is that its requested env scopes GRADLE_USER_HOME
                    # to a private per-export directory. Return a real short-lived
                    # child process so communicate() and termination are exercised.
                    # AC5/AC6: build-only, never install, never keep a daemon.
                    self.assertEqual(["./gradlew", "assembleRelease", "--no-daemon", "--console=plain"], argv)
                    self.assertEqual(root, kwargs["cwd"])
                    self.assertIs(True, kwargs.get("start_new_session"))
                    env = kwargs["env"]
                    home = Path(env["GRADLE_USER_HOME"])
                    gradle_homes.append(home)
                    self.assertTrue(home.is_dir())
                    self.assertNotEqual(Path.home() / ".gradle", home)
                    self.assertEqual(0o600, keystores[0].stat().st_mode & 0o777)
                    self.assertNotIn("fixture-password-for-redaction", " ".join(argv))
                    self.assertNotIn(DEVICE_SECRET, " ".join(argv))
                    # HOLOC-73: the device credential reaches Gradle by environment only.
                    self.assertEqual("holocene-auto", env["HOLOCENE_AUTO_DEVICE_ID"])
                    self.assertEqual(DEVICE_SECRET, env["HOLOCENE_AUTO_DEVICE_SECRET"])
                    script = f"printf 'sign --ks-pass pass:fixture-password-for-redaction device=%s\\n' '{DEVICE_SECRET}'; exit {code}"
                    return real_popen(["sh", "-c", script],
                                      stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
                def check_output(argv, **kwargs):
                    if argv[0] == "node": return b'{"version":"0.2.11","android_code":13}'
                    return "package: name='io.automaticai.holocene' versionCode='13' versionName='0.2.11'\n"
                def run(argv, **kwargs):
                    self.assertTrue(argv[0].endswith("apksigner"))
                    return subprocess.CompletedProcess(argv, 0)
                import io
                output = io.StringIO()
                with patch.object(module, "ROOT", root), patch.object(module, "AUTO", root), patch.object(module, "vault", side_effect=vault), patch.object(module.subprocess, "Popen", side_effect=fake_popen), patch.object(module.subprocess, "run", side_effect=run), patch.object(module.subprocess, "check_output", side_effect=check_output), patch.object(module.sys, "argv", [EXPORT]), patch.object(module.sys, "stdout", output):
                    if code:
                        with self.assertRaises(RuntimeError): module.build()
                    else: module.build()
                self.assertNotIn("fixture-password-for-redaction", output.getvalue())
                self.assertNotIn(DEVICE_SECRET, output.getvalue())
                self.assertIn("[REDACTED]", output.getvalue())
                self.assertFalse(keystores[0].exists())
                self.assertFalse(keystores[0].parent.exists())
                self.assertFalse(gradle_homes[0].exists())

    def test_export_refuses_a_missing_or_malformed_device_secret_before_gradle(self):
        spec = importlib.util.spec_from_file_location("hub_apk_device", ROOT / EXPORT)
        assert spec is not None and spec.loader is not None
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual("holocene-auto", module.DEVICE_ID)
        self.assertEqual("op://DeLoSecrets/Holocene Auto digest device/secret", module.DEVICE_REF)
        for bad in [b"", b"short", b"has space " + b"x" * 40, b'quote"' + b"x" * 40]:
            with self.subTest(bad=bad[:6]):
                def vault(*args, bad=bad):
                    if args[0] == "item":
                        return json.dumps({"fields": [{"label": "key_alias", "value": "a"}], "files": [{"name": "keystore"}]}).encode()
                    return bad if args[-1] == module.DEVICE_REF else b"fixture-password"
                with patch.object(module, "vault", side_effect=vault), \
                        patch.object(module.subprocess, "check_output", return_value=b'{"version":"0.2.11","android_code":13}'), \
                        patch.object(module.subprocess, "Popen") as popen, patch.object(module.sys, "argv", [EXPORT]):
                    with self.assertRaises(RuntimeError) as raised:
                        module.build()
                    popen.assert_not_called()
                    if bad:
                        self.assertNotIn(bad.decode(), str(raised.exception))

    def test_gradle_turns_the_device_env_into_empty_safe_buildconfig_fields(self):
        text = (ROOT / AUTHORITY).read_text()
        self.assertIn('environmentVariable("HOLOCENE_AUTO_DEVICE_SECRET")', text)
        self.assertIn('environmentVariable("HOLOCENE_AUTO_DEVICE_ID")', text)
        self.assertIn('orElse("")', text)  # unset secret -> empty field, so CI/debug builds still build
        self.assertIn("buildConfig = true", text)
        self.assertEqual(1, text.count('buildConfigField("String", "DEVICE_SECRET"'))

    def test_export_terminates_gradle_group_and_cleans_up_on_sigterm(self):
        # Real child CLI over a private fixture: fake op hands out fake signing
        # material and a fake gradlew (a real child process group that sleeps).
        # SIGTERM must stop and reap the whole Gradle group and remove both the
        # keystore and the private Gradle user home.
        with tempfile.TemporaryDirectory(prefix="holoc82-sigterm-") as temp:
            root = Path(temp)
            env, tmp = _export_fixture(root, "fixture-sigterm-password",
                                       "echo $$ > \"$FIXTURE/gradlew.pid\"\nsleep 600 &\necho $! > \"$FIXTURE/sleep.pid\"\nwait\n")
            proc = subprocess.Popen(["/usr/bin/python3", "-B", "apps/auto/tools/build_hub_apk.py"],
                                    cwd=root, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    text=True, start_new_session=True)
            try:
                self.assertTrue(_wait_for(lambda: (root / "sleep.pid").exists() and (root / "sleep.pid").read_text().strip()),
                                "fake gradlew never started")
                keystores = [p for p in tmp.glob("holocene-auto-hub-apk-*") if (p / "release.jks").exists()]
                self.assertTrue(keystores, "fake gradlew never saw the exported keystore")
                gradle_homes = [p for p in tmp.glob("holocene-auto-hub-gradle-*") if p.is_dir()]
                self.assertTrue(gradle_homes, "private Gradle user home never appeared")
                gradle_pid = int((root / "gradlew.pid").read_text())
                sleep_pid = int((root / "sleep.pid").read_text())
                os.killpg(proc.pid, signal.SIGTERM)
                _, stderr = proc.communicate(timeout=30)
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
            self.assertNotIn("fixture-sigterm-password", stderr)
            self.assertEqual(1, proc.returncode)
            # The Gradle wrapper led its own group; nothing in it may survive.
            self.assertTrue(_wait_for(lambda: not _alive(sleep_pid), timeout=5), "Gradle child left running after SIGTERM")
            self.assertFalse(_alive(gradle_pid), "Gradle wrapper left running after SIGTERM")
            self.assertEqual([], _group_members(gradle_pid))
            self.assertFalse(keystores[0].exists(), "keystore left behind after SIGTERM")
            self.assertFalse(gradle_homes[0].exists(), "private Gradle home left behind after SIGTERM")
            self.assertEqual([], list(tmp.iterdir()))

    def test_sigterm_while_waiting_for_a_silent_child_does_not_deadlock(self):
        # The child closes its output and keeps running, so communicate() is in
        # its final blocking wait holding Popen's wait lock when SIGTERM lands.
        # A handler that waited on the child itself would hang here forever.
        with tempfile.TemporaryDirectory(prefix="holoc82-waitlock-") as temp:
            root = Path(temp)
            env, tmp = _export_fixture(root, "fixture-waitlock-password",
                                       "echo $$ > \"$FIXTURE/gradlew.pid\"\nexec >/dev/null 2>&1\nexec sleep 600\n")
            proc = subprocess.Popen(["/usr/bin/python3", "-B", "apps/auto/tools/build_hub_apk.py"],
                                    cwd=root, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    text=True, start_new_session=True)
            try:
                self.assertTrue(_wait_for(lambda: (root / "gradlew.pid").exists()), "fake gradlew never started")
                import time
                time.sleep(0.5)
                gradle_pid = int((root / "gradlew.pid").read_text())
                os.killpg(proc.pid, signal.SIGTERM)
                proc.communicate(timeout=20)
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.communicate()
                    self.fail("export hung after SIGTERM during the child wait")
            self.assertEqual(1, proc.returncode)
            self.assertTrue(_wait_for(lambda: not _alive(gradle_pid), timeout=5))
            self.assertEqual([], list(tmp.iterdir()))

    def test_export_scopes_secret_bearing_gradle_logs_to_a_private_home(self):
        # A fake gradlew writes a secret-bearing daemon log under its
        # GRADLE_USER_HOME, exactly like a real single-use daemon's
        # daemon-<version>/daemon-*.out.log, and leaves a daemon detached in its
        # own session (setsid, as Gradle does) that would recreate the home. The
        # export must scope that home to a private per-export directory, stop the
        # straggler and remove the home, never touching the operator's shared
        # Gradle logs, while stdout stays redacted.
        with tempfile.TemporaryDirectory(prefix="holoc82-gradlehome-") as temp:
            root = Path(temp)
            env, tmp = _export_fixture(root, "fixture-daemon-log-password", (
                "daemon_dir=\"$GRADLE_USER_HOME/daemon/8.11.1\"\n"
                "mkdir -p \"$daemon_dir\"\n"
                "echo \"synthetic-signing-failure-password=fixture-daemon-log-password\" > \"$daemon_dir/daemon-4242.out.log\"\n"
                "setsid sh -c 'echo $$ > \"$FIXTURE/daemon.pid\"; trap \"\" TERM; while :; do sleep 0.1; done' </dev/null >/dev/null 2>&1 &\n"
                "while [ ! -s \"$FIXTURE/daemon.pid\" ]; do sleep 0.05; done\n"
                "echo 'sign --ks-pass pass:fixture-daemon-log-password'\n"
                "echo \"device secret seen=$HOLOCENE_AUTO_DEVICE_SECRET id=$HOLOCENE_AUTO_DEVICE_ID\"\n"
                "exit 7\n"))
            shared_gradle = Path.home() / ".gradle"
            before = {p for p in shared_gradle.glob("daemon/*/daemon-*.out.log")} if shared_gradle.exists() else set()
            try:
                result = subprocess.run(["/usr/bin/python3", "-B", "apps/auto/tools/build_hub_apk.py"],
                                        cwd=root, env=env, text=True, capture_output=True, timeout=60)
                daemon_pid = int((root / "daemon.pid").read_text())
                daemon_survived = _alive(daemon_pid)
            finally:
                pid_file = root / "daemon.pid"
                if pid_file.exists() and pid_file.read_text().strip() and _alive(int(pid_file.read_text())):
                    os.kill(int(pid_file.read_text()), signal.SIGKILL)
            self.assertEqual(1, result.returncode)
            self.assertNotIn("fixture-daemon-log-password", result.stdout)
            self.assertIn("[REDACTED]", result.stdout)
            self.assertNotIn("fixture-daemon-log-password", result.stderr)
            # HOLOC-73: the device secret reached Gradle's environment and is redacted like the password.
            self.assertIn("id=holocene-auto", result.stdout)
            self.assertNotIn(DEVICE_SECRET, result.stdout + result.stderr)
            # The detached daemon ignores SIGTERM; the export must still stop it.
            self.assertFalse(daemon_survived, "detached Gradle daemon outlived the export")
            self.assertEqual([], list(tmp.iterdir()), "private Gradle home or keystore dir left behind")
            if shared_gradle.exists():
                after = {p for p in shared_gradle.glob("daemon/*/daemon-*.out.log")}
                self.assertEqual(before, after)
                for p in after:
                    self.assertNotIn("fixture-daemon-log-password", p.read_text(errors="replace"))


if __name__ == "__main__":
    unittest.main()
