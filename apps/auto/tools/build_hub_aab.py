#!/usr/bin/env python3
"""Build-only Play AAB adapter: the android.bundle hook of tools/ci/mobile-deploy.json.

mobile-deploy-hub owns bumps, the Play upload, releases and installs. This builds
`bundleRelease` through the same vault-signed Gradle path as the APK
(build_hub_apk.signed_gradle), then reads the bundle itself and refuses (deleting it, so
nothing is left where the hub looks) unless it is exactly the app the hub asked for:

- HUB_PLAY_PACKAGE, when set, must be the one Auto package. A different Play app is never
  inferred or built here.
- The base manifest carries that package and the authority's versionCode and versionName.
- The bundle is a verified JAR signature that covers every entry, with exactly one signer.
- The signer is HUB_PLAY_UPLOAD_SHA256 when the hub pins one, and the manifest's
  android.signer_sha256 (the existing release key) otherwise. A bundle signed with the
  existing key is held to both.

- The per-device credential (HOLOC-73) is absent. It is never handed to the bundle build,
  and the bundle's every entry is searched for it, because the APK export that runs just
  before shares the Gradle build directory. Play and the hub's retained bundle (a run
  artifact of a public repository) are not the private sideload channel.

A matching signer proves which key signed the bundle, not that Play accepts that key as the
app's upload certificate: MOBI56 qualifies the upload certificate.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_hub_apk as apk  # noqa: E402  (the shared vault-signed Gradle path)

ROOT = Path(__file__).resolve().parents[3]
MANIFEST = "tools/ci/mobile-deploy.json"
BUNDLE_HOOK = "mise run auto:hub-aab"
BUNDLE_ARTIFACT = "apps/auto/app/build/outputs/bundle/release/app-release.aab"
ANDROID_NS = "http://schemas.android.com/apk/res/android"
SHA256 = re.compile(r"[0-9a-f]{64}")
PIN = re.compile(r"[0-9a-fA-F]{64}|[0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){31}")
# The hub's own reference shape (lib/manifest.mjs signingRef): op://vault/item/field, never a value.
SIGNING_REF = re.compile(r"op://[^\r\n\0/]+/[^\r\n\0/]+/[^\r\n\0]+")
SIGNING_VARS = {"key": "HUB_PLAY_SIGNING_KEY_REF", "alias": "HUB_PLAY_SIGNING_ALIAS_REF",
                "password": "HUB_PLAY_SIGNING_PASSWORD_REF"}
SIGNATURE_FILE = re.compile(r"META-INF/(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)")
# The JDK tools' verdicts are parsed, so pin their language.
ENGLISH = ["-J-Duser.language=en", "-J-Duser.country=US"]


def refuse(what, detail):
    return RuntimeError(f"HOLOCENE_AAB_REFUSED {what}: {detail}")


def play_request(env=None):
    """What the hub asked the bundle hook for: (package, upload pin or None, signing refs or None).

    Checked before any secret is read. Refs only ever come from the hub (the manifest's
    android.bundle_signing); this adapter never manufactures one."""
    env = os.environ if env is None else env
    package = env.get("HUB_PLAY_PACKAGE", "")
    if package and package != apk.PACKAGE:
        raise refuse("package", f"the hub asks for Play app {package}; Holocene Auto builds only {apk.PACKAGE} "
                                "and never infers another Play app")
    pin = env.get("HUB_PLAY_UPLOAD_SHA256", "")
    if pin:
        if not PIN.fullmatch(pin):
            raise refuse("upload-pin", "HUB_PLAY_UPLOAD_SHA256 must be a SHA-256 certificate digest")
        pin = pin.replace(":", "").lower()
    refs = {key: env.get(name, "") for key, name in SIGNING_VARS.items()}
    given = [SIGNING_VARS[key] for key, ref in refs.items() if ref]
    if not given:
        return apk.PACKAGE, pin or None, None
    if len(given) != len(refs):
        raise refuse("signing", f"the hub's signing references come as a set of three; only {', '.join(given)} is set")
    for key, ref in refs.items():
        if not SIGNING_REF.fullmatch(ref):
            raise refuse("signing", f"{SIGNING_VARS[key]} must be an op://vault/item/field reference")
    # Without a pin, a key from the hub's references is held to the existing release key below.
    return apk.PACKAGE, pin or None, refs


def manifest_binding():
    """The committed manifest must point the hub at this hook and its artifact; returns its signer pin."""
    android = json.loads((ROOT / MANIFEST).read_text()).get("android") or {}
    if (android.get("package"), android.get("bundle"), android.get("bundle_artifact")) != (apk.PACKAGE, BUNDLE_HOOK, BUNDLE_ARTIFACT):
        raise refuse("manifest", f"{MANIFEST} must bind android.bundle to `{BUNDLE_HOOK}` and "
                                 f"android.bundle_artifact to {BUNDLE_ARTIFACT} for {apk.PACKAGE}")
    if not SHA256.fullmatch(str(android.get("signer_sha256", ""))):
        raise refuse("manifest", "android.signer_sha256 must be the existing release key's lowercase SHA-256")
    return android["signer_sha256"]


# ------------------------------------------------------------------ the base manifest (aapt2 proto XML)

def _fields(buffer):
    at = 0

    def varint():
        nonlocal at
        value = shift = 0
        while True:
            if at >= len(buffer) or shift > 63:
                raise refuse("manifest", "truncated protobuf in the base manifest")
            byte = buffer[at]
            at += 1
            value |= (byte & 0x7F) << shift
            if not byte & 0x80:
                return value
            shift += 7

    while at < len(buffer):
        key = varint()
        number, wire = key >> 3, key & 7
        if wire == 0:
            yield number, varint()
        elif wire in (1, 2, 5):
            length = {1: 8, 5: 4}.get(wire) or varint()
            if at + length > len(buffer):
                raise refuse("manifest", "truncated protobuf in the base manifest")
            yield number, buffer[at:at + length]
            at += length
        else:
            raise refuse("manifest", f"protobuf wire type {wire} in the base manifest")


def _message(value):
    if not isinstance(value, bytes):
        raise refuse("manifest", "malformed protobuf in the base manifest")
    return value


def bundle_manifest(proto):
    """package, versionCode and versionName of a bundle's base/manifest/AndroidManifest.xml.

    aapt2 XmlNode: element 1 { name 3, attribute 4 { namespace_uri 1, name 2, value 3,
    compiled_item 6 { prim 7 { int_decimal_value 6 } } } }."""
    roots = [value for number, value in _fields(proto) if number == 1]
    if len(roots) != 1:
        raise refuse("manifest", "the base manifest has no single root element")
    tag, attributes = None, []
    for number, value in _fields(_message(roots[0])):
        if number == 3:
            tag = _message(value).decode()
        elif number == 4:
            attribute = {"namespace": "", "name": "", "value": "", "number": None}
            for field, inner in _fields(_message(value)):
                if field in (1, 2, 3):
                    attribute[{1: "namespace", 2: "name", 3: "value"}[field]] = _message(inner).decode()
                elif field == 6:
                    for kind, item in _fields(_message(inner)):
                        if kind == 7:
                            for primitive, integer in _fields(_message(item)):
                                if primitive == 6 and isinstance(integer, int):
                                    attribute["number"] = integer - (1 << 32) if integer >= 1 << 31 else integer
            attributes.append(attribute)
    if tag != "manifest":
        raise refuse("manifest", f"the base manifest root is <{tag}>, not <manifest>")

    def one(name, namespace):
        found = [a for a in attributes if a["name"] == name and a["namespace"] == namespace]
        if len(found) != 1:
            raise refuse("manifest", f"the base manifest must carry exactly one {name}, found {len(found)}")
        return found[0]

    code = one("versionCode", ANDROID_NS)
    version_code = code["number"] if code["number"] is not None else (int(code["value"]) if code["value"].isdigit() else None)
    return {"package": one("package", "")["value"], "versionCode": version_code,
            "versionName": one("versionName", ANDROID_NS)["value"]}


# ------------------------------------------------------------------ the JAR signature

def _manifest_sections(text):
    sections, current, last = [], {}, None
    for line in re.split(r"\r\n|\n|\r", text):
        if line.startswith(" ") and last is not None:
            current[last] += line[1:]
        elif not line:
            if current:
                sections.append(current)
            current, last = {}, None
        else:
            key, _, value = line.partition(": ")
            current[key] = value
            last = key
    if current:
        sections.append(current)
    return sections


def check_signature_coverage(names, manifest_mf):
    """Every payload entry has a digest in META-INF/MANIFEST.MF, and there is exactly one signature."""
    if manifest_mf is None:
        raise refuse("signature", "the bundle has no META-INF/MANIFEST.MF; it is unsigned")
    digested = {section["Name"] for section in _manifest_sections(manifest_mf.decode("utf-8"))[1:]
                if "Name" in section and any(key.upper().endswith("-DIGEST") for key in section)}
    uncovered = [name for name in names if not name.endswith("/") and not SIGNATURE_FILE.fullmatch(name) and name not in digested]
    if uncovered:
        raise refuse("signature", f"{len(uncovered)} bundle entries are not covered by the signature (first: {uncovered[0]})")
    files = [name for name in names if re.fullmatch(r"META-INF/[^/]+\.SF", name)]
    blocks = [name for name in names if re.fullmatch(r"META-INF/[^/]+\.(?:RSA|DSA|EC)", name)]
    if len(files) != 1 or len(blocks) != 1:
        raise refuse("signer", f"the bundle must carry exactly one signer, found {len(files)} signature files "
                               f"and {len(blocks)} signature blocks")


def jdk(name):
    home = os.environ.get("JAVA_HOME")
    if home and (Path(home) / "bin" / name).is_file():
        return str(Path(home) / "bin" / name)
    found = shutil.which(name)
    if not found:
        raise refuse("signature", f"{name} (JDK) is required to verify the bundle signature")
    return found


def parse_signers(printed):
    """`keytool -printcert -jarfile`: one "Signer #N:" block each, led by its leaf certificate."""
    signers = []
    for block in re.split(r"^Signer #\d+:\s*$", printed, flags=re.M)[1:]:
        found = re.search(r"^\s*SHA256:\s*([0-9A-F]{2}(?::[0-9A-F]{2}){31})\s*$", block, re.M | re.I)
        signers.append(found.group(1).replace(":", "").lower() if found else None)
    return signers


def jar_signers(aab):
    verified = subprocess.run([jdk("jarsigner"), *ENGLISH, "-verify", str(aab)],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if verified.returncode or not re.search(r"^jar verified\.?\s*$", verified.stdout, re.M):
        raise refuse("signature", "jarsigner did not verify the bundle (unsigned, or a broken signature)")
    if re.search(r"unsigned entries", verified.stdout, re.I):
        raise refuse("signature", "the bundle holds entries the signature does not cover")
    printed = subprocess.run([jdk("keytool"), *ENGLISH, "-printcert", "-jarfile", str(aab)],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if printed.returncode:
        raise refuse("signer", "keytool could not read the bundle's signer certificate")
    return parse_signers(printed.stdout)


def inspect_bundle(aab, expected, upload_pin=None, release_pin=None, forbidden=()):
    """Identity and signer of the built bundle, or a refusal. Returns the facts for the report.

    `upload_pin` is the hub's HUB_PLAY_UPLOAD_SHA256; `release_pin` the signer the key used
    must have (the manifest's android.signer_sha256), None when only the upload pin applies.
    `forbidden` are secret values no entry may contain; a refusal never names the value."""
    if not aab.is_file() or not aab.stat().st_size:
        raise refuse("artifact", f"Gradle left no bundle at {BUNDLE_ARTIFACT}")
    try:
        with zipfile.ZipFile(aab) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)):
                raise refuse("zip", "the bundle repeats an entry name")
            proto = archive.read("base/manifest/AndroidManifest.xml") if "base/manifest/AndroidManifest.xml" in names else None
            manifest_mf = archive.read("META-INF/MANIFEST.MF") if "META-INF/MANIFEST.MF" in names else None
            secrets = [value.encode() for value in forbidden]
            if any(not value for value in secrets):
                raise refuse("device-credential", "an empty value cannot be searched for")
            for name in names:
                data = archive.read(name)
                if any(value in data for value in secrets):
                    raise refuse("device-credential", f"{name} carries the private per-device credential (HOLOC-73); "
                                                      "a Play bundle never may")
    except zipfile.BadZipFile as error:
        raise refuse("zip", "the bundle is not a zip archive") from error
    if proto is None:
        raise refuse("manifest", "base/manifest/AndroidManifest.xml is missing; this is not an app bundle")
    identity = bundle_manifest(proto)
    for key, want in (("package", apk.PACKAGE), ("versionCode", expected["android_code"]), ("versionName", expected["version"])):
        if identity[key] != want:
            raise refuse(key, f"the bundle carries {identity[key]!r}, the Auto authority says {want!r}")
    check_signature_coverage(names, manifest_mf)
    signers = jar_signers(aab)
    if len(signers) != 1 or signers[0] is None:
        raise refuse("signer", f"the bundle must carry exactly one signer, found {len(signers)}")
    signer = signers[0]
    if upload_pin and signer != upload_pin:
        raise refuse("signer", f"the bundle is signed with {signer}, not the hub's Play upload certificate {upload_pin} "
                               "(HUB_PLAY_UPLOAD_SHA256)")
    if release_pin and signer != release_pin:
        raise refuse("signer", f"the bundle is signed with {signer}, not the existing release key {release_pin} "
                               "(android.signer_sha256)")
    data = aab.read_bytes()
    return {**identity, "signer_sha256": signer, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def build():
    if len(sys.argv) != 1:
        raise RuntimeError("build-only bundle export accepts no release/upload/install/bump arguments")
    package, upload_pin, refs = play_request()
    release_pin = manifest_binding()
    expected = apk.authority()
    artifact = ROOT / BUNDLE_ARTIFACT
    # Never leave an older bundle where the hub looks if this build fails.
    artifact.unlink(missing_ok=True)
    signing = apk.release_signing(refs)
    # Read only to prove its absence from the bundle; never handed to Gradle or printed.
    device_secret = apk.vault("read", "--no-newline", apk.DEVICE_REF).decode()
    if not apk.DEVICE_SECRET_PATTERN.fullmatch(device_secret):
        raise RuntimeError("the Holocene Auto device secret must resolve to a 32-256 character token")

    def verify(sdk):
        # The hub's own key with its own pin answers to that pin; every other signing is the existing key.
        facts = inspect_bundle(artifact, expected, upload_pin, None if refs and upload_pin else release_pin,
                               forbidden=(device_secret,))
        apk.refuse_duplicated_monitors_in_zip(sdk, artifact, "base/dex/")
        key = "hub bundle_signing references" if refs else "existing release signing item"
        print(f"HOLOCENE_AAB_SIGNER_VERIFIED sha256={facts['signer_sha256']} key={key}")
        if upload_pin:
            print(f"HOLOCENE_AAB_PLAY_UPLOAD_PIN matched {upload_pin}")
        else:
            print("HOLOCENE_AAB_PLAY_UPLOAD_PIN absent: no Play upload certificate is pinned; "
                  "Play acceptance of this signer is unverified (MOBI56 qualifies it)")
        print(json.dumps({"artifact": BUNDLE_ARTIFACT, "package": package, "version": facts["versionName"],
                          "android_code": facts["versionCode"], "signer_sha256": facts["signer_sha256"],
                          "sha256": facts["sha256"], "bytes": facts["bytes"],
                          "play_upload_pin": "matched" if upload_pin else "absent", "play_acceptance": "unverified"}))

    try:
        # None: the per-device credential stays out of the Play bundle, even one inherited from the shell.
        apk.signed_gradle("bundleRelease", "release AAB", signing, None, verify, "auto:hub-aab", redact=(device_secret,))
    except BaseException:
        # Any failure (a Gradle error after it wrote the bundle, a signal, a refusal) leaves nothing unverified behind.
        artifact.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    try:
        build()
    except (RuntimeError, OSError, ValueError, subprocess.CalledProcessError) as error:
        # Never stringify subprocess output or secret-bearing argv here.
        print(f"auto:hub-aab: {error}", file=sys.stderr)
        sys.exit(1)
