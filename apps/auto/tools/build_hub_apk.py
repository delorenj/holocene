#!/usr/bin/env python3
"""Build-only APK adapter; mobile-deploy-hub owns bumps, publication and installs."""
import json
import os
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
    binary = __import__("shutil").which("op")
    if binary is None or Path(binary).resolve() == Path("/usr/bin/op").resolve():
        raise RuntimeError("the op-router wrapper must be on PATH; the frozen 1Password CLI is forbidden")
    result = subprocess.run([binary, *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode:
        raise RuntimeError("op-router could not resolve the existing release signing material")
    return result.stdout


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
    # Per-export private Gradle user home: daemon writes here and we clean it on all exits.
    export_private_gradle_home = Path(tempfile.mkdtemp(prefix="holocene-auto-hub-gradle-", dir=tempfile.gettempdir()))
    env["GRADLE_USER_HOME"] = str(export_private_gradle_home)
    # The private directory and keystore are removed on success and every error path.
    with tempfile.TemporaryDirectory(prefix="holocene-auto-hub-apk-") as temp:
        keystore = Path(temp) / "release.jks"
        vault("read", "--out-file", str(keystore), f"{REF}/keystore")
        keystore.chmod(0o600)
        env.update(
            HOLOCENE_AUTO_RELEASE_KEYSTORE=str(keystore),
            HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD=password,
            HOLOCENE_AUTO_RELEASE_KEY_ALIAS=aliases[0],
            HOLOCENE_AUTO_RELEASE_KEY_PASSWORD=password,
        )
        try:
            # Do not persist a raw log: Android failures can echo signing passwords.
            # A private Gradle user home ensures daemon logs are scoped to this export only.
            # We coordinate child termination on SIGTERM/SIGINT so cleanup always runs.
            proc = subprocess.Popen(
                ["./gradlew", "assembleRelease", "--no-daemon", "--console=plain"],
                cwd=AUTO, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            try:
                proc.wait()
            except KeyboardInterrupt:
                # Propagate termination to the child process group so the daemon exits cleanly.
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                raise
            output = proc.stdout.decode(errors="replace").replace(password, "[REDACTED]")
        finally:
            # Remove the private Gradle user home to erase daemon logs; leave shared GRADLE_USER_HOME untouched.
            shutil.rmtree(export_private_gradle_home, ignore_errors=True)
        if proc.returncode:
            raise RuntimeError(f"Gradle release APK export failed (exit {proc.returncode})")
    sys.stdout.write(output)


if __name__ == "__main__":
    try:
        build()
    except (RuntimeError, OSError, ValueError) as error:
        # Never stringify subprocess output or secret-bearing argv here.
        print(f"auto:hub-apk: {error}", file=sys.stderr)
        sys.exit(1)
