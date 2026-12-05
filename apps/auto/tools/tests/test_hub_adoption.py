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
        # The proof is about the hub migration itself (64dd394, HOLOC-82), so it reads the workflow as that commit
        # left it. Later deliberate edits to deploy-web.yml (e5ac347's edge retry) are the web deploy's own history,
        # not drift from the migration, and must not fail the Auto check.
        migrated = subprocess.check_output(["git", "show", "64dd394:.github/workflows/deploy-web.yml"], cwd=ROOT, text=True)
        self.assertEqual(expected, migrated)

    def test_manifest_has_only_repo_root_apk_and_build_only_aab_contract(self):
        manifest = json.loads((ROOT / "tools/ci/mobile-deploy.json").read_text())
        self.assertEqual({"schema", "project", "version", "android"}, set(manifest))
        self.assertEqual(2, manifest["schema"])
        self.assertEqual({"slug": "holocene-auto", "name": "Holocene Auto"}, manifest["project"])
        self.assertEqual({"read": "node " + HOOK, "bump": "node " + HOOK + " bump"}, manifest["version"])
        # HOLOC-86: the Play AAB hook rides beside the APK lane. No bundle_signing, no store
        # package or upload pin: MOBI56 owns the Play app, its upload certificate and publisher.
        self.assertEqual({"package", "export", "artifact", "signer_sha256", "bundle", "bundle_artifact"}, set(manifest["android"]))
        self.assertEqual("io.automaticai.holocene", manifest["android"]["package"])
        self.assertEqual("mise run auto:hub-apk", manifest["android"]["export"])
        self.assertEqual("apps/auto/app/build/outputs/apk/release/app-release.apk", manifest["android"]["artifact"])
        self.assertRegex(manifest["android"]["signer_sha256"], r"^[a-f0-9]{64}$")
        self.assertEqual("mise run auto:hub-aab", manifest["android"]["bundle"])
        self.assertEqual("apps/auto/app/build/outputs/bundle/release/app-release.aab", manifest["android"]["bundle_artifact"])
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
                import zipfile
                with zipfile.ZipFile(artifact, "w") as fake_apk:  # explicit fake APK fixture, not real build evidence
                    fake_apk.writestr("classes.dex", b"dex\n035\x00fixture")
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



AAB_EXPORT = "apps/auto/tools/build_hub_aab.py"
AAB_ARTIFACT = "apps/auto/app/build/outputs/bundle/release/app-release.aab"
ANDROID_NS = "http://schemas.android.com/apk/res/android"
AAB_PASSWORD = "fixture-aab-store-password-" + "p" * 12  # hermetic fake; never a real credential
HUB_PLAY_ENV = ["HUB_PLAY_PACKAGE", "HUB_PLAY_UPLOAD_SHA256", "HUB_PLAY_SIGNING_KEY_REF",
                "HUB_PLAY_SIGNING_ALIAS_REF", "HUB_PLAY_SIGNING_PASSWORD_REF"]
_JDK_HOME = os.environ.get("JAVA_HOME") or str(Path.home() / ".local/share/jdk")
_JDK_BIN = Path(_JDK_HOME) / "bin"


def _jdk(name):
    candidate = _JDK_BIN / name
    return str(candidate) if candidate.is_file() else shutil.which(name)


HAVE_JDK = all(_jdk(tool) for tool in ["keytool", "jarsigner"])


def _varint(value):
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        out.append(byte | (0x80 if value else 0))
        if not value:
            return bytes(out)


def _field(number, payload):
    if isinstance(payload, int):
        return _varint(number << 3) + _varint(payload)
    return _varint(number << 3 | 2) + _varint(len(payload)) + payload


def _attribute(name, value, namespace="", number=None):
    body = (_field(1, namespace.encode()) if namespace else b"") + _field(2, name.encode()) + _field(3, value.encode())
    if number is not None:
        body += _field(6, _field(7, _field(6, number)))
    return _field(4, body)


def _proto_manifest(package, code, name):
    """An aapt2 proto XmlNode <manifest> like the one bundleRelease writes into base/manifest."""
    element = (_field(3, b"manifest") + _attribute("package", package)
               + _attribute("versionCode", str(code), ANDROID_NS, code) + _attribute("versionName", name, ANDROID_NS))
    return _field(1, element)


def _write_aab(path, package, code, name, extra=None):
    with zipfile_module().ZipFile(path, "w") as archive:
        archive.writestr("BundleConfig.pb", b"\x0a\x00")
        archive.writestr("base/manifest/AndroidManifest.xml", _proto_manifest(package, code, name))
        archive.writestr("base/dex/classes.dex", b"dex\n035\x00fixture")
        for entry, data in (extra or {}).items():
            archive.writestr(entry, data)


def zipfile_module():
    import zipfile
    return zipfile


def _keystore(path, alias, password, dname):
    subprocess.run([_jdk("keytool"), "-J-Duser.language=en", "-genkeypair", "-keystore", str(path), "-storetype", "PKCS12",
                    "-storepass", password, "-keypass", password, "-alias", alias, "-keyalg", "RSA", "-keysize", "2048",
                    "-validity", "2", "-dname", dname], check=True, capture_output=True)
    printed = subprocess.run([_jdk("keytool"), "-J-Duser.language=en", "-list", "-v", "-keystore", str(path),
                              "-storepass", password, "-alias", alias], check=True, capture_output=True, text=True).stdout
    return re.search(r"SHA256:\s*([0-9A-F:]{95})", printed).group(1).replace(":", "").lower()


def _sign(aab, keystore, alias, password, out=None):
    subprocess.run([_jdk("jarsigner"), "-J-Duser.language=en", "-keystore", str(keystore), "-storepass", password,
                    "-digestalg", "SHA-256", *(["-signedjar", str(out)] if out else []), str(aab), alias],
                   check=True, capture_output=True)


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(HAVE_JDK, "keytool/jarsigner (a JDK) are needed to sign fixture bundles")
class BundleAdapterTests(unittest.TestCase):
    """HOLOC-86: the build-only Play AAB hook (auto:hub-aab). Fixture keystores are minted
    here with keytool and never come from the vault: these are NOT AAB, Play or device proof."""

    @classmethod
    def setUpClass(cls):
        cls.keys = tempfile.TemporaryDirectory(prefix="holoc86-aab-keys-")
        base = Path(cls.keys.name)
        cls.release_jks, cls.other_jks = base / "release.p12", base / "other.p12"
        cls.release_sha = _keystore(cls.release_jks, "fixture-alias", AAB_PASSWORD, "CN=Holocene Fixture Release")
        cls.other_sha = _keystore(cls.other_jks, "other-alias", AAB_PASSWORD, "CN=Holocene Fixture Other")
        cls.start = json.loads(subprocess.check_output(["node", HOOK], cwd=ROOT, text=True).splitlines()[-1])

    @classmethod
    def tearDownClass(cls):
        cls.keys.cleanup()

    def fixture(self, *, gradle="good", package="io.automaticai.holocene", code=None, name=None, sign_with="release",
                extra=None):
        """A private checkout copy with this branch's manifest, the release key pinned in it,
        a fake op that serves the fixture keystore, and a fake gradlew that writes a bundle."""
        temp = tempfile.TemporaryDirectory(prefix="holoc86-aab-")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        for rel in [EXPORT, AAB_EXPORT, HOOK, AUTHORITY, "tools/ci/mobile-deploy.json"]:
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / rel, root / rel)
        manifest = json.loads((root / "tools/ci/mobile-deploy.json").read_text())
        manifest["android"]["signer_sha256"] = self.release_sha
        (root / "tools/ci/mobile-deploy.json").write_text(json.dumps(manifest, indent=2) + "\n")
        aab = root / AAB_ARTIFACT
        aab.parent.mkdir(parents=True)
        aab.write_bytes(b"a stale bundle from an older build")
        unsigned = root / "fixture-unsigned.aab"
        _write_aab(unsigned, package, self.start["android_code"] if code is None else code,
                   self.start["version"] if name is None else name, extra)
        if sign_with:
            jks, alias = (self.release_jks, "fixture-alias") if sign_with == "release" else (self.other_jks, "other-alias")
            _sign(unsigned, jks, alias, AAB_PASSWORD)
            if sign_with == "both":
                _sign(unsigned, self.release_jks, "fixture-alias", AAB_PASSWORD)
        bindir = root / "bin"
        bindir.mkdir()
        calls = root / "calls"
        (bindir / "op").write_text(
            "#!/bin/sh\n"
            "printf '%s\\n' \"$*\" >> \"$FIXTURE_CALLS/op\"\n"
            "case \"$1\" in\n"
            "  item) printf '%s' '{\"fields\":[{\"label\":\"key_alias\",\"value\":\"fixture-alias\"}],\"files\":[{\"name\":\"keystore\"}]}';;\n"
            "  read)\n"
            "    if [ \"$2\" = \"--out-file\" ]; then cp \"$FIXTURE_KEYSTORE\" \"$3\";\n"
            "    elif [ \"$3\" = \"op://DeLoSecrets/Holocene Auto digest device/secret\" ]; then printf '%s' \"$FIXTURE_DEVICE\";\n"
            "    elif [ \"$3\" = \"op://Fixture/hub-key/alias\" ]; then printf 'fixture-alias';\n"
            "    else printf '%s' \"$FIXTURE_PASSWORD\"; fi;;\n"
            "  *) exit 64;;\n"
            "esac\n")
        bodies = {
            "good": "cp \"$FIXTURE/fixture-unsigned.aab\" \"$FIXTURE/apps/auto/app/build/outputs/bundle/release/app-release.aab\"\n",
            "fail": "echo 'FAILURE: storePassword=$HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD'\nexit 3\n",
            "none": "true\n",
            # Writes a well-formed signed bundle, then fails: the unverified bytes must not stay behind.
            "partial": "cp \"$FIXTURE/fixture-unsigned.aab\" \"$FIXTURE/apps/auto/app/build/outputs/bundle/release/app-release.aab\"\n"
                       "echo 'FAILURE: storePassword=$HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD'\nexit 3\n",
        }
        (root / "apps/auto/gradlew").write_text(
            "#!/bin/sh\n"
            "printf '%s\\n' \"$*\" > \"$FIXTURE_CALLS/gradle-args\"\n"
            # Only the adapter's own variables are recorded: never dump a whole environment to disk.
            "env | grep '^HOLOCENE_AUTO_' | cut -d= -f1 | sort > \"$FIXTURE_CALLS/gradle-env\"\n"
            "echo \"signing with $HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD alias $HOLOCENE_AUTO_RELEASE_KEY_ALIAS\"\n"
            "echo \"device=${HOLOCENE_AUTO_DEVICE_SECRET:-absent}\"\n"
            + bodies[gradle].replace("$HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD", "${HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD}"))
        for tool in [bindir / "op", root / "apps/auto/gradlew"]:
            tool.chmod(0o755)
        for tool in ["git", "gh", "adb", "curl"]:
            trap = bindir / tool
            trap.write_text("#!/bin/sh\nprintf '%s\\n' \"$0 $*\" >> \"$FIXTURE_CALLS/forbidden\"\nexit 99\n")
            trap.chmod(0o755)
        calls.mkdir()
        # A fake SDK whose dexdump reports no methods: the monitor gate runs, the fixture dex is not real bytecode.
        dexdump = root / "sdk/build-tools/35.0.0/dexdump"
        dexdump.parent.mkdir(parents=True)
        dexdump.write_text("#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$FIXTURE_CALLS/dexdump\"\n")
        dexdump.chmod(0o755)
        tmp = root / "tmp"
        tmp.mkdir()
        # Hermetic: no hub variables and no real vault session reach the fixture (its op is fake).
        env = {key: value for key, value in os.environ.items()
               if key not in HUB_PLAY_ENV and not key.startswith(("OP_", "BWS_", "BW_"))}
        env.update(PATH=f"{bindir}:{_JDK_BIN}:{os.environ['PATH']}", TMPDIR=str(tmp), FIXTURE=str(root),
                   FIXTURE_CALLS=str(calls), FIXTURE_KEYSTORE=str(self.release_jks), FIXTURE_PASSWORD=AAB_PASSWORD,
                   FIXTURE_DEVICE=DEVICE_SECRET, JAVA_HOME=_JDK_HOME, ANDROID_HOME=str(root / "sdk"),
                   # A device secret in the caller's shell must still never reach the Play bundle.
                   HOLOCENE_AUTO_DEVICE_SECRET=DEVICE_SECRET, HOLOCENE_AUTO_DEVICE_ID="holocene-auto")
        return root, env, tmp

    def run_export(self, root, env, *args):
        return subprocess.run(["/usr/bin/python3", "-B", AAB_EXPORT, *args], cwd=root, env=env, text=True,
                              capture_output=True, timeout=120)

    def assert_clean(self, root, tmp, result):
        self.assertEqual([], list(tmp.iterdir()), "keystore or private Gradle home left behind")
        self.assertNotIn(AAB_PASSWORD, result.stdout + result.stderr)
        self.assertNotIn(DEVICE_SECRET, result.stdout + result.stderr)
        self.assertFalse((root / "calls/forbidden").exists(), "the bundle hook ran git/gh/adb/curl")
        self.assertEqual(snapshot_authority(ROOT), snapshot_authority(root))

    def test_builds_exact_authority_bundle_signed_by_the_release_pin_with_no_play_claim(self):
        root, env, tmp = self.fixture()
        result = self.run_export(root, env)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assert_clean(root, tmp, result)
        self.assertEqual("bundleRelease --no-daemon --console=plain", (root / "calls/gradle-args").read_text().strip())
        # The Play bundle never carries the private per-device credential, even one from the caller's shell.
        self.assertEqual(["HOLOCENE_AUTO_RELEASE_KEYSTORE", "HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD",
                          "HOLOCENE_AUTO_RELEASE_KEY_ALIAS", "HOLOCENE_AUTO_RELEASE_KEY_PASSWORD"],
                         (root / "calls/gradle-env").read_text().split())
        self.assertIn("device=absent", result.stdout)
        self.assertIn("[REDACTED]", result.stdout)
        # Read once, only to prove the built bundle does not carry it.
        self.assertIn("read --no-newline op://DeLoSecrets/Holocene Auto digest device/secret",
                      (root / "calls/op").read_text().splitlines())
        report = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual({"artifact": AAB_ARTIFACT, "package": "io.automaticai.holocene", "version": self.start["version"],
                          "android_code": self.start["android_code"], "signer_sha256": self.release_sha,
                          "play_upload_pin": "absent", "play_acceptance": "unverified"},
                         {k: v for k, v in report.items() if k not in ("sha256", "bytes")})
        import hashlib
        self.assertEqual(hashlib.sha256((root / AAB_ARTIFACT).read_bytes()).hexdigest(), report["sha256"])
        self.assertIn(f"HOLOCENE_AAB_SIGNER_VERIFIED sha256={self.release_sha}", result.stdout)
        self.assertIn("Play acceptance of this signer is unverified (MOBI56", result.stdout)

    def test_hub_package_and_matching_upload_pin_are_accepted(self):
        root, env, tmp = self.fixture()
        colons = ":".join(self.release_sha[i:i + 2] for i in range(0, 64, 2)).upper()
        result = self.run_export(root, {**env, "HUB_PLAY_PACKAGE": "io.automaticai.holocene", "HUB_PLAY_UPLOAD_SHA256": colons})
        self.assertEqual(0, result.returncode, result.stderr)
        self.assert_clean(root, tmp, result)
        self.assertIn(f"HOLOCENE_AAB_PLAY_UPLOAD_PIN matched {self.release_sha}", result.stdout)
        report = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(("matched", "unverified"), (report["play_upload_pin"], report["play_acceptance"]))

    def test_wrong_play_package_or_malformed_request_refuses_before_any_secret_or_build(self):
        for extra, needle in [({"HUB_PLAY_PACKAGE": "io.automaticai.holocene.play"}, "REFUSED package"),
                              ({"HUB_PLAY_UPLOAD_SHA256": "not-a-digest"}, "REFUSED upload-pin"),
                              ({"HUB_PLAY_SIGNING_KEY_REF": "op://Fixture/hub-key/keystore"}, "REFUSED signing"),
                              ({"HUB_PLAY_SIGNING_KEY_REF": "/tmp/raw.jks", "HUB_PLAY_SIGNING_ALIAS_REF": "op://Fixture/hub-key/alias",
                                "HUB_PLAY_SIGNING_PASSWORD_REF": "op://Fixture/hub-key/password"}, "REFUSED signing")]:
            with self.subTest(env=sorted(extra)):
                root, env, tmp = self.fixture()
                result = self.run_export(root, {**env, **extra})
                self.assertEqual(1, result.returncode)
                self.assertIn(needle, result.stderr)
                self.assertFalse((root / "calls/op").exists(), "a secret was read before the request was checked")
                self.assertFalse((root / "calls/gradle-args").exists())
                self.assertTrue((root / AAB_ARTIFACT).exists(), "refused before touching any artifact")
                self.assert_clean(root, tmp, result)

    def test_wrong_identity_or_signer_refuses_and_removes_the_bundle(self):
        start = None
        cases = [
            ({"package": "io.automaticai.holocene.other"}, {}, "REFUSED package"),
            ({"code": "next"}, {}, "REFUSED versionCode"),
            ({"name": "0.0.0-wrong"}, {}, "REFUSED versionName"),
            ({"sign_with": None}, {}, "REFUSED signature"),
            ({"sign_with": "other"}, {}, "REFUSED signer"),
            ({"sign_with": "both"}, {}, "REFUSED signer"),
            ({}, {"HUB_PLAY_UPLOAD_SHA256": "ab" * 32}, "REFUSED signer"),
            # A stale constant-inlined class from the APK export would carry it; signed, so only this check stops it.
            ({"extra": {"base/root/stale/BuildConfig.txt": DEVICE_SECRET}}, {}, "REFUSED device-credential"),
        ]
        for kwargs, extra, needle in cases:
            with self.subTest(case=needle, kwargs=kwargs, pinned=bool(extra)):
                if kwargs.get("code") == "next":
                    kwargs = {"code": self.start["android_code"] + 1}
                root, env, tmp = self.fixture(**kwargs)
                result = self.run_export(root, {**env, **extra})
                self.assertEqual(1, result.returncode, result.stdout)
                self.assertIn(needle, result.stderr)
                self.assertFalse((root / AAB_ARTIFACT).exists(), "a refused bundle was left where the hub looks")
                self.assert_clean(root, tmp, result)

    def test_unsigned_payload_entries_are_refused(self):
        root, env, tmp = self.fixture()
        import zipfile
        with zipfile.ZipFile(root / "fixture-unsigned.aab", "a") as archive:
            archive.writestr("base/root/smuggled.txt", "not covered by the signature")
        result = self.run_export(root, env)
        self.assertEqual(1, result.returncode)
        self.assertIn("REFUSED signature", result.stderr)
        self.assertFalse((root / AAB_ARTIFACT).exists())
        self.assert_clean(root, tmp, result)

    def test_each_signature_layer_refuses_uncovered_entries_on_its_own(self):
        # Two independent layers: the zip's own MANIFEST.MF digest coverage (pure Python) and the
        # JDK's jarsigner verdict. Each must refuse a smuggled entry without the other's help.
        module = _load("hub_aab_layers", ROOT / AAB_EXPORT)
        with tempfile.TemporaryDirectory(prefix="holoc86-aab-layers-") as temp:
            aab = Path(temp) / "signed.aab"
            _write_aab(aab, "io.automaticai.holocene", self.start["android_code"], self.start["version"])
            _sign(aab, self.release_jks, "fixture-alias", AAB_PASSWORD)
            import zipfile
            with zipfile.ZipFile(aab) as archive:
                names, mf = archive.namelist(), archive.read("META-INF/MANIFEST.MF")
            module.check_signature_coverage(names, mf)
            self.assertEqual([self.release_sha], module.jar_signers(aab))
            with self.assertRaisesRegex(RuntimeError, "REFUSED signature: 1 bundle entries are not covered"):
                module.check_signature_coverage([*names, "base/root/smuggled.txt"], mf)
            with self.assertRaisesRegex(RuntimeError, "REFUSED signer: the bundle must carry exactly one signer"):
                module.check_signature_coverage([*names, "META-INF/SECOND.SF", "META-INF/SECOND.RSA"], mf)
            with self.assertRaisesRegex(RuntimeError, "REFUSED signature: the bundle has no META-INF/MANIFEST.MF"):
                module.check_signature_coverage([n for n in names if not n.startswith("META-INF/")], None)
            tampered = Path(temp) / "tampered.aab"
            with zipfile.ZipFile(aab) as source, zipfile.ZipFile(tampered, "w") as target:
                for info in source.infolist():
                    data = source.read(info.filename)
                    target.writestr(info, data + b"!" if info.filename == "base/dex/classes.dex" else data)
            with zipfile.ZipFile(tampered) as archive:
                module.check_signature_coverage(archive.namelist(), archive.read("META-INF/MANIFEST.MF"))
            with self.assertRaisesRegex(RuntimeError, "REFUSED signature: jarsigner did not verify the bundle"):
                module.jar_signers(tampered)
            with zipfile.ZipFile(aab, "a") as archive:
                archive.writestr("base/root/smuggled.txt", "not covered by the signature")
            with self.assertRaisesRegex(RuntimeError, "REFUSED signature: the bundle holds entries the signature does not cover"):
                module.jar_signers(aab)
            # End to end, the adapter consults the coverage layer itself: with jarsigner's verdict
            # faked to a clean pass, a smuggled entry is still refused.
            with patch.object(module, "jar_signers", return_value=[self.release_sha]):
                with self.assertRaisesRegex(RuntimeError, "REFUSED signature: 1 bundle entries are not covered"):
                    module.inspect_bundle(aab, self.start, None, self.release_sha)

    def test_hub_signing_references_are_read_as_given_and_held_to_a_pin(self):
        refs = {"HUB_PLAY_SIGNING_KEY_REF": "op://Fixture/hub-key/keystore",
                "HUB_PLAY_SIGNING_ALIAS_REF": "op://Fixture/hub-key/alias",
                "HUB_PLAY_SIGNING_PASSWORD_REF": "op://Fixture/hub-key/password"}
        root, env, tmp = self.fixture()
        result = self.run_export(root, {**env, **refs, "HUB_PLAY_UPLOAD_SHA256": self.release_sha})
        self.assertEqual(0, result.returncode, result.stderr)
        self.assert_clean(root, tmp, result)
        reads = (root / "calls/op").read_text().splitlines()
        self.assertTrue(any(line.endswith("op://Fixture/hub-key/keystore") for line in reads))
        self.assertIn("read --no-newline op://Fixture/hub-key/alias", reads)
        self.assertIn("read --no-newline op://Fixture/hub-key/password", reads)
        self.assertFalse(any(line.startswith("item ") for line in reads), "fell back to the default signing item")
        self.assertIn("key=hub bundle_signing references", result.stdout)
        # Hub references without a pin are held to the existing release key: a different key refuses.
        root, env, tmp = self.fixture(sign_with="other")
        result = self.run_export(root, {**env, **refs})
        self.assertEqual(1, result.returncode)
        self.assertIn("not the existing release key", result.stderr)
        self.assertFalse((root / AAB_ARTIFACT).exists())
        self.assert_clean(root, tmp, result)

    def test_gradle_failure_and_missing_output_redact_clean_and_leave_no_bundle(self):
        for gradle in ["fail", "none", "partial"]:
            with self.subTest(gradle=gradle):
                root, env, tmp = self.fixture(gradle=gradle)
                result = self.run_export(root, env)
                self.assertEqual(1, result.returncode)
                self.assertIn("[REDACTED]", result.stdout)
                self.assertFalse((root / AAB_ARTIFACT).exists(), "the stale bundle survived a failed build")
                self.assert_clean(root, tmp, result)

    def test_a_missing_or_malformed_device_secret_refuses_before_gradle(self):
        for bad in ["", "short"]:
            with self.subTest(bad=bad):
                root, env, tmp = self.fixture()
                result = self.run_export(root, {**env, "FIXTURE_DEVICE": bad})
                self.assertEqual(1, result.returncode)
                self.assertIn("device secret must resolve to a 32-256 character token", result.stderr)
                self.assertFalse((root / "calls/gradle-args").exists())
                self.assertFalse((root / AAB_ARTIFACT).exists())
                self.assert_clean(root, tmp, result)

    def test_unbound_manifest_and_extra_arguments_refuse_before_secrets(self):
        root, env, tmp = self.fixture()
        manifest = json.loads((root / "tools/ci/mobile-deploy.json").read_text())
        manifest["android"]["bundle_artifact"] = "apps/auto/elsewhere.aab"
        (root / "tools/ci/mobile-deploy.json").write_text(json.dumps(manifest))
        result = self.run_export(root, env)
        self.assertEqual(1, result.returncode)
        self.assertIn("REFUSED manifest", result.stderr)
        root, env, tmp = self.fixture()
        for args in [("--upload",), ("release",), ("bump", "patch")]:
            result = self.run_export(root, env, *args)
            self.assertEqual(1, result.returncode)
            self.assertIn("accepts no release/upload/install/bump arguments", result.stderr)
        self.assertFalse((root / "calls/op").exists())
        self.assert_clean(root, tmp, result)

    def test_mise_task_and_manifest_bind_the_same_build_only_hook(self):
        tasks = tomllib.loads((ROOT / "mise.toml").read_text())["tasks"]
        self.assertEqual("/usr/bin/python3 -B '{{config_root}}/apps/auto/tools/build_hub_aab.py'", tasks["auto:hub-aab"]["run"])
        self.assertIsNone(OUT_OF_HUB_TASK_TEXT.search(json.dumps(tasks["auto:hub-aab"])))
        module = _load("hub_aab_binding", ROOT / AAB_EXPORT)
        self.assertEqual(AAB_ARTIFACT, module.BUNDLE_ARTIFACT)
        self.assertEqual(json.loads((ROOT / "tools/ci/mobile-deploy.json").read_text())["android"]["signer_sha256"],
                         module.manifest_binding())
        source = (ROOT / AAB_EXPORT).read_text()
        for forbidden in ["androidpublisher", "gh release", "upload-artifact", "adb install", "git tag", "store_package",
                          "bundletool"]:
            self.assertNotIn(forbidden, source)


def snapshot_authority(root):
    return (root / AUTHORITY).read_bytes()
class DexMonitorGateTests(unittest.TestCase):
    """0.2.12 and 0.2.13 crashed on launch: a synchronized block copied into finally/use paths failed ART verify."""
    DUMP = """
  Virtual methods   -
    #0              : (in Lsh/delo/holocene/auto/SessionFocusClient;)
      name          : 'cancel'
0001: monitor-enter v1
0002: monitor-exit v1
    #1              : (in Lsh/delo/holocene/auto/SessionFocusClient;)
      name          : 'request'
0003: monitor-enter v2
0004: monitor-exit v2
0005: monitor-enter v2
    #2              : (in Lokhttp3/internal/Foo;)
      name          : 'bar'
0006: monitor-enter v0
0007: monitor-enter v0
"""

    def module(self):
        spec = importlib.util.spec_from_file_location("hub_apk_dex", ROOT / EXPORT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_only_our_methods_with_copied_monitors_are_refused(self):
        self.assertEqual(self.module().duplicated_monitors(self.DUMP),
                         ["Lsh/delo/holocene/auto/SessionFocusClient;request"])

    def test_a_single_lock_per_method_passes(self):
        clean = self.DUMP.split("    #1")[0]
        self.assertEqual(self.module().duplicated_monitors(clean), [])

    def test_both_release_adapters_run_the_gate(self):
        self.assertIn("refuse_duplicated_monitors_in_zip(sdk, artifact)", (ROOT / EXPORT).read_text())
        self.assertIn('refuse_duplicated_monitors_in_zip(sdk, artifact, "base/dex/")',
                      (ROOT / "apps/auto/tools/build_hub_aab.py").read_text())


if __name__ == "__main__":
    unittest.main()
