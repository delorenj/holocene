#!/usr/bin/env python3
"""Build-only APK adapter; mobile-deploy-hub owns bumps, publication and installs."""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
AUTO = ROOT / "apps/auto"
ARTIFACT = "apps/auto/app/build/outputs/apk/release/app-release.apk"
ITEM = "Holocene Android Auto release signing"
REF = f"op://DeLoSecrets/{ITEM}"


def vault(*args):
    # op is the op-router/OpenBao wrapper; never fall back to /usr/bin/op.
    binary = shutil.which("op")
    if binary is None or Path(binary).resolve() == Path("/usr/bin/op").resolve():
        raise RuntimeError("the op-router wrapper must be on PATH; the frozen 1Password CLI is forbidden")
    result = subprocess.run([binary, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        raise RuntimeError("op-router could not resolve the existing release signing material")
    return result.stdout


def _terminate_child(proc, grace=5):
    """Terminate the Gradle child and its whole process group, then reap it.

    The child runs in its own session (start_new_session=True), so killpg
    reaches the wrapper, the JVM and any single-use daemon together.
    """
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        proc.wait(timeout=grace)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait()


def build():
    if len(sys.argv) != 1:
        raise RuntimeError("build-only export accepts no release/install/bump arguments")
    expected = json.loads(subprocess.check_output(["node", "apps/auto/tools/hub-version.mjs"], cwd=ROOT))
    item = json.loads(vault("item", "get", ITEM, "--vault", "DeLoSecrets", "--format", "json"))
    aliases = [field.get("value") for field in item.get("fields", []) if field.get("label") == "key_alias"]
    if len(aliases) != 1 or not aliases[0] or not any(f.get("name") == "keystore" for f in item.get("files", [])):
        raise RuntimeError("release signing item needs one key_alias and its existing keystore attachment")
    password = vault("read", "--no-newline", f"{REF}/password").decode()
    if not password:
        raise RuntimeError("release signing password is empty")
    env = os.environ.copy()
    sdk = Path(env.get("ANDROID_HOME", str(Path.home() / "Android/Sdk")))
    env["ANDROID_HOME"] = str(sdk)
    # Per-export private Gradle user home: daemon logs can persist a raw signing
    # password even when stdout is redacted, so they must never reach the
    # operator's shared ~/.gradle. This directory is removed on every exit path.
    gradle_home = Path(tempfile.mkdtemp(prefix="holocene-auto-hub-gradle-"))
    env["GRADLE_USER_HOME"] = str(gradle_home)
    proc = None

    def interrupted(signum, _frame):
        # Termination signals unwind the stacks below, whose cleanup removes the
        # keystore dir and the private Gradle home. SIGKILL and host crashes
        # cannot be intercepted; that is a documented limit.
        if proc is not None and proc.poll() is None:
            _terminate_child(proc)
        raise RuntimeError(f"auto:hub-apk terminated by signal {signum}; cleaned up the export")

    handlers = {sig: signal.signal(sig, interrupted) for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)}
    try:
        with tempfile.TemporaryDirectory(prefix="holocene-auto-hub-apk-") as temp:
            keystore = Path(temp) / "release.jks"
            vault("read", "--out-file", str(keystore), f"{REF}/keystore")
            keystore.chmod(0o600)
            env.update(HOLOCENE_AUTO_RELEASE_KEYSTORE=str(keystore),
                       HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD=password,
                       HOLOCENE_AUTO_RELEASE_KEY_ALIAS=aliases[0],
                       HOLOCENE_AUTO_RELEASE_KEY_PASSWORD=password)
            # Never persist a raw log: Android failures can echo signing passwords.
            proc = subprocess.Popen(["./gradlew", "assembleRelease", "--no-daemon", "--console=plain"],
                                    cwd=AUTO, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    start_new_session=True)
            try:
                output, _ = proc.communicate()
            except BaseException:
                # Any abnormal unwind (signals, BaseException) first stops the Gradle
                # child group; normal completion does not reach this branch.
                if proc.poll() is None:
                    _terminate_child(proc)
                raise
            output = output.decode(errors="replace").replace(password, "[REDACTED]")
            sys.stdout.write(output)
            if proc.returncode:
                raise RuntimeError(f"Gradle release APK export failed (exit {proc.returncode})")
        artifact = ROOT / ARTIFACT
        tools = sdk / "build-tools/35.0.0"
        subprocess.run([str(tools / "apksigner"), "verify", "--print-certs", str(artifact)], check=True)
        badging = subprocess.check_output([str(tools / "aapt"), "dump", "badging", str(artifact)], text=True)
        identity = re.search(r"^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging, re.M)
        if not identity or identity.groups() != ("io.automaticai.holocene", str(expected["android_code"]), expected["version"]):
            raise RuntimeError("built APK package/version/code does not match the Auto authority")
        print(json.dumps({"artifact": ARTIFACT, "package": identity[1], **expected}))
    finally:
        for sig, previous in handlers.items():
            signal.signal(sig, previous)
        shutil.rmtree(gradle_home, ignore_errors=True)


if __name__ == "__main__":
    try:
        build()
    except (RuntimeError, OSError, ValueError, subprocess.CalledProcessError) as error:
        # Never stringify subprocess output or secret-bearing argv here.
        print(f"auto:hub-apk: {error}", file=sys.stderr)
        sys.exit(1)
