#!/usr/bin/env python3
"""Build-only APK adapter; mobile-deploy-hub owns bumps, publication and installs.

Its vault-signed Gradle path (signed_gradle) is shared with the Play AAB adapter, build_hub_aab.py."""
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
# The one Holocene Auto application id (Gradle applicationId, the manifest's android.package).
PACKAGE = "io.automaticai.holocene"
ITEM = "Holocene Android Auto release signing"
REF = f"op://DeLoSecrets/{ITEM}"
# HOLOC-73: the generic per-device credential of the native host (device id -> secret).
# Read through op-router, handed to Gradle by environment only, and turned into BuildConfig
# fields that only native Kotlin sees. Never written to a file, argv or a log.
DEVICE_ID = "holocene-auto"
DEVICE_REF = "op://DeLoSecrets/Holocene Auto digest device/secret"
DEVICE_SECRET_PATTERN = re.compile(r"[A-Za-z0-9._~+/=-]{32,256}")
# Our own code. A method here with more than one monitor-enter is a synchronized block that Kotlin copied into
# finally/`use` paths; release D8 turns that into bytecode ART's verifier rejects at class load ("expected to be
# within a catch-all ... monitor is held"). That crashed Auto 0.2.12 and 0.2.13 on launch while the build was green.
OWN_CODE = "Lsh/delo/"


def duplicated_monitors(dexdump_text):
    """Methods of our own code holding more than one monitor-enter, from `dexdump -d` output."""
    counts, owner, method = {}, None, None
    for line in dexdump_text.splitlines():
        found = re.match(r"\s+#\d+\s+: \(in (L[^;]+;)\)", line)
        if found:
            owner, method = found[1], None
            continue
        found = re.match(r"\s+name\s+: '([^']+)'", line)
        if found:
            method = found[1]
            continue
        if "monitor-enter" in line and owner and method and owner.startswith(OWN_CODE):
            key = f"{owner}{method}"
            counts[key] = counts.get(key, 0) + 1
    return sorted(key for key, count in counts.items() if count > 1)


def refuse_duplicated_monitors(sdk, dex_files):
    """Refuse a release whose own code would fail ART verification at class load."""
    dexdump = sdk / "build-tools/35.0.0/dexdump"
    bad = []
    for dex in dex_files:
        bad += duplicated_monitors(subprocess.check_output([str(dexdump), "-d", str(dex)], text=True,
                                                           stderr=subprocess.DEVNULL))
    if bad:
        raise RuntimeError("release dex would fail ART verification (a synchronized block copied into "
                           "finally/use paths; move the lock into its own small function): " + ", ".join(bad))
    print(f"HOLOCENE_DEX_MONITORS_VERIFIED files={len(dex_files)}")


def refuse_duplicated_monitors_in_zip(sdk, archive, prefix=""):
    """Extract classes*.dex under prefix (APK root, or base/dex/ for an AAB) and run the monitor gate."""
    import zipfile
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(archive) as zf:
        names = [n for n in zf.namelist() if re.fullmatch(re.escape(prefix) + r"classes\d*\.dex", n)]
        if not names:
            raise RuntimeError(f"no classes*.dex under '{prefix}' in {archive}")
        paths = []
        for name in names:
            path = Path(tmp) / name.replace("/", "_")
            path.write_bytes(zf.read(name))
            paths.append(path)
        refuse_duplicated_monitors(sdk, paths)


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
    """Terminate the Gradle client's process group, then reap the client.

    The client runs in its own session (start_new_session=True), so killpg
    reaches the wrapper and the client JVM. Gradle's single-use daemon setsid()s
    into a session of its own; _stop_home_processes() handles it.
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


def _home_processes(home):
    """Pids whose environment names this export's private GRADLE_USER_HOME."""
    needle = f"GRADLE_USER_HOME={home}".encode()
    found = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit() or int(entry.name) == os.getpid():
            continue
        try:
            if needle in (entry / "environ").read_bytes().split(b"\0"):
                found.append(int(entry.name))
        except OSError:
            continue
    return found


def _stop_home_processes(home, grace=5.0):
    """Stop everything still running against the private home: the detached
    single-use daemon, and any child forked before a signal bound `proc`.
    They hold the signing password and device secret in their environment and would recreate the
    home after it is removed."""
    import time
    for sig, wait in ((signal.SIGTERM, grace), (signal.SIGKILL, 2.0)):
        pids = _home_processes(home)
        if not pids:
            return
        for pid in pids:
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + wait
        while time.monotonic() < deadline and _home_processes(home):
            time.sleep(0.05)


SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)


def authority():
    """The Auto version authority as {"version", "android_code"} (hub-version.mjs, read-only)."""
    return json.loads(subprocess.check_output(["node", "apps/auto/tools/hub-version.mjs"], cwd=ROOT))


def release_signing(refs=None):
    """(keystore reference, alias, password) of a release signing key, read through op-router.

    Default: the existing "Holocene Android Auto release signing" item (its keystore
    attachment, its one key_alias field and its password). `refs` ({"key", "alias",
    "password"} op:// references) is only ever what mobile-deploy-hub handed a bundle
    hook (HUB_PLAY_SIGNING_*_REF); nothing here invents one."""
    if refs is None:
        item = json.loads(vault("item", "get", ITEM, "--vault", "DeLoSecrets", "--format", "json"))
        aliases = [field.get("value") for field in item.get("fields", []) if field.get("label") == "key_alias"]
        if len(aliases) != 1 or not aliases[0] or not any(f.get("name") == "keystore" for f in item.get("files", [])):
            raise RuntimeError("release signing item needs one key_alias and its existing keystore attachment")
        password = vault("read", "--no-newline", f"{REF}/password").decode()
        if not password:
            raise RuntimeError("release signing password is empty")
        return f"{REF}/keystore", aliases[0], password
    alias = vault("read", "--no-newline", refs["alias"]).decode()
    if not alias or "\n" in alias or "\r" in alias:
        raise RuntimeError("the signing alias reference must resolve to one non-empty line")
    password = vault("read", "--no-newline", refs["password"]).decode()
    if not password:
        raise RuntimeError("the signing password reference resolved to an empty value")
    return refs["key"], alias, password


def signed_gradle(task, what, signing, device_secret, verify, name, redact=()):
    """Run one vault-signed release Gradle task, build-only, then `verify(sdk)` its output.

    The one secret-handling path for every Holocene Auto release artifact (APK and AAB).
    `device_secret` None keeps the per-device credential out of the build entirely,
    including one inherited from the caller's shell. `redact` names further values that
    must never reach the printed Gradle output."""
    keystore_ref, alias, password = signing
    env = os.environ.copy()
    if device_secret is None:
        env.pop("HOLOCENE_AUTO_DEVICE_SECRET", None)
        env.pop("HOLOCENE_AUTO_DEVICE_ID", None)
    sdk = Path(env.get("ANDROID_HOME", str(Path.home() / "Android/Sdk")))
    env["ANDROID_HOME"] = str(sdk)
    # Per-export private Gradle user home: daemon logs can persist a raw signing
    # password even when stdout is redacted, so they must never reach the
    # operator's shared ~/.gradle. This directory is removed on every exit path.
    gradle_home = Path(tempfile.mkdtemp(prefix="holocene-auto-hub-gradle-"))
    env["GRADLE_USER_HOME"] = str(gradle_home)
    proc = None

    def interrupted(signum, _frame):
        # Only raise: the except branch below stops the child once any frame
        # holding Popen's wait lock has unwound (calling proc.wait() here could
        # deadlock on it). Further signals are ignored until cleanup finishes,
        # so a second signal cannot abort the removal of the keystore and home.
        # SIGKILL and host crashes cannot be intercepted; that is a documented limit.
        for sig in SIGNALS:
            signal.signal(sig, signal.SIG_IGN)
        raise RuntimeError(f"{name} terminated by signal {signum}; cleaned up the export")

    handlers = {sig: signal.signal(sig, interrupted) for sig in SIGNALS}
    keystore_dir = None
    try:
        # Removed in the signal-safe finally below, never by a context manager
        # whose own cleanup a signal could interrupt.
        keystore_dir = Path(tempfile.mkdtemp(prefix="holocene-auto-hub-apk-"))
        keystore = keystore_dir / "release.jks"
        vault("read", "--out-file", str(keystore), keystore_ref)
        keystore.chmod(0o600)
        env.update(HOLOCENE_AUTO_RELEASE_KEYSTORE=str(keystore),
                   HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD=password,
                   HOLOCENE_AUTO_RELEASE_KEY_ALIAS=alias,
                   HOLOCENE_AUTO_RELEASE_KEY_PASSWORD=password)
        if device_secret is not None:
            env.update(HOLOCENE_AUTO_DEVICE_ID=DEVICE_ID, HOLOCENE_AUTO_DEVICE_SECRET=device_secret)
        # Never persist a raw log: Android failures can echo signing passwords.
        proc = subprocess.Popen(["./gradlew", task, "--no-daemon", "--console=plain"],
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
        output = output.decode(errors="replace")
        for value in (password, device_secret, *redact):
            if value:
                output = output.replace(value, "[REDACTED]")
        sys.stdout.write(output)
        if proc.returncode:
            raise RuntimeError(f"Gradle {what} export failed (exit {proc.returncode})")
        shutil.rmtree(keystore_dir, ignore_errors=True)
        verify(sdk)
    finally:
        # Ignore signals through cleanup, then restore the previous handlers last.
        for sig in SIGNALS:
            signal.signal(sig, signal.SIG_IGN)
        try:
            if proc is not None and proc.poll() is None:
                _terminate_child(proc)
            _stop_home_processes(gradle_home)
        finally:
            if keystore_dir is not None:
                shutil.rmtree(keystore_dir, ignore_errors=True)
            shutil.rmtree(gradle_home, ignore_errors=True)
            for sig, previous in handlers.items():
                signal.signal(sig, previous)


def build():
    if len(sys.argv) != 1:
        raise RuntimeError("build-only export accepts no release/install/bump arguments")
    expected = authority()
    signing = release_signing()
    device_secret = vault("read", "--no-newline", DEVICE_REF).decode()
    if not DEVICE_SECRET_PATTERN.fullmatch(device_secret):
        raise RuntimeError("the Holocene Auto device secret must resolve to a 32-256 character token")

    def verify(sdk):
        artifact = ROOT / ARTIFACT
        tools = sdk / "build-tools/35.0.0"
        subprocess.run([str(tools / "apksigner"), "verify", "--print-certs", str(artifact)], check=True)
        badging = subprocess.check_output([str(tools / "aapt"), "dump", "badging", str(artifact)], text=True)
        identity = re.search(r"^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging, re.M)
        if not identity or identity.groups() != (PACKAGE, str(expected["android_code"]), expected["version"]):
            raise RuntimeError("built APK package/version/code does not match the Auto authority")
        refuse_duplicated_monitors_in_zip(sdk, artifact)
        print(json.dumps({"artifact": ARTIFACT, "package": identity[1], **expected}))

    signed_gradle("assembleRelease", "release APK", signing, device_secret, verify, "auto:hub-apk")


if __name__ == "__main__":
    try:
        build()
    except (RuntimeError, OSError, ValueError, subprocess.CalledProcessError) as error:
        # Never stringify subprocess output or secret-bearing argv here.
        print(f"auto:hub-apk: {error}", file=sys.stderr)
        sys.exit(1)
