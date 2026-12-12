# HOLOC-107 — native enrollment implementation candidate

## Scope and authority

- Worktree: `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-107-native-enrollment`.
- Branch: `holoc-107-native-enrollment`; candidate based on
  `29e8e554c14a2a529747346262a9c2441e81965f`. Candidate commit is identified by git history.
- Read-only protocol reference: HOLOC-105 worktree, HEAD
  `9830792d76b0344c295615e26c4d9287c62f7334`, especially
  `apps/api/auto-enrollment-proof.md` and its actual routes, proof module and store.
  No server code copied, commits pulled, other worktrees changed or board writes made.
- No vault, live enrollment, actual device credentials, operator tokens, service restarts, permission changes,
  device/emulator access, installation, upload, release, merge or deployment during implementation.
  A candidate-branch push is authorized for preservation, not deployment.
- This is **source delivery**, not Android/Play/Honda or production acceptance.

## Decision

Build enrollment for **all Auto native private-endpoint consumers**, not a Wingman exception
(`belsky-doctrine`). Both production client factories require application context and share
`AutoNativeAccess`; the former implicit build-only factories are gone. Explicit fixture seams remain.
An alternative of caching the bearer in each client would strand clients created before enrollment.
An alternative of falling back whenever decryption failed could silently switch identity.

No parked restriction is introduced (`nothing-parked-only`). The native controller has no car-mode
input; HOLOC-108 owns UI, wheel/voice entry and actual moving-host acceptance.

## Implementation and AC evidence

1. **Fresh no-credential install:** `AutoEnrollmentController.start()` creates/loads a native signing
   identity, begins, signs and confirms. It returns a native-only pending state and eight-digit code,
   preserving leading zeroes. The operator approves independently; deliberate `check()` reads status
   and performs proof-bound redemption only on `approved`. No native `/approve` or `/recover` call,
   operator token, parked gate, automatic polling, startup or resume network action exists.
   Duplicate `start()` while pending preserves the same request/code.
2. **Persistence:** `AndroidEnrollmentIdentity` uses a reusable P-256 AndroidKeyStore signing alias.
   `AndroidCredentialCipher` uses a separate AndroidKeyStore AES-256-GCM key with a random IV and
   version-bound AAD. The full version/id/bearer envelope is encrypted before atomic storage in
   `Context.noBackupFilesDir`. Neither key needs biometric authentication or a setup dialog.
   Decryption never recreates a missing key. Working decrypt/serialization byte arrays are cleared after
   use; JVM Strings and serialization buffers necessarily exist transiently in native memory.
   No plaintext credential is written to disk.
   These provider choices follow the [Android Keystore documentation](https://developer.android.com/privacy-and-security/keystore);
   hardware/StrongBox backing is not claimed.
3. **Shared dynamic selection:** `AgentPad` creates both `PadDigestClient` and `SessionFocusClient`
   using the application-context factory. Both resolve immediately before each authenticated request.
   There is no bearer snapshot in a production client, WebView setting, preference, URL or JS bridge.
4. **Precedence:** usable enrolled identity wins, even when the build has a sideload fallback. Only
   `Absent` permits that fallback. `Unusable` (corruption, I/O failure, missing/invalidated key,
   missing record with an extant encryption alias) denies both clients. Play with neither credential
   performs no private HTTP requests. Build/release injection code is unchanged.
5. **Secret boundary:** credential/reply/state wrappers redact `toString`; controller outcomes are
   fixed enums, not exception/server text. Non-200 enrollment bodies are discarded. No new logging or
   JavaScript interface is added. Header-safe ASCII credential validation rejects control characters,
   oversized tokens and vault references rather than trimming or transmitting them.
6. **Failures/retries:** only a completely validated redeemed id/bearer can be installed. Atomic
   encrypted records cannot expose half an id/bearer. A failed pristine-store write rolls back its
   record/key; an orphan or unreadable state fails closed. Failed begin/confirm/status requests do not
   touch credential storage or disable an otherwise valid sideload fallback.

### Native integration contract

- Access: `AutoNativeAccess.from(applicationContext).enrollment`.
- `state()` is a nonblocking immutable snapshot. `start()`/`check()` are synchronous serialized
  operations and must run on a worker, not Android's UI thread. Construction does not generate keys,
  read network state or start requests.
- `start()` on an already enrolled store returns `COMPLETE` without network. This means locally
  persisted, not a live server authorization check.
- `PENDING` exposes only the native speakable `code`. `RETRY` with a code means check the existing
  request; without a code, explicitly start a new request. No timers or automatic retry are owned here.
- Pending enrollment metadata is intentionally memory-only. After process death an explicit new
  start is required; the signing alias is reusable, and an already persisted credential remains usable.
- A lost confirm response cannot recover the rotated challenge from the candidate's status API.
  Explicit new start creates a new request; it never blindly replays confirm.
- A failed/ambiguous redeem first requires another status read. Only a server still reporting
  `approved` permits another redemption. `issuing`, `failed`, `redeemed`, `recovering` and `recovered`
  without a locally committed credential mean `RECOVERY_REQUIRED`, never another mint.
- A remote issuance followed by lost response/local write failure can leave a remote orphan.
  Explicitly beginning anew does **not** revoke it. Owner/operator investigation remains necessary;
  the server candidate intentionally refuses recovery of `issuing`/`failed` without a future fence.
  Native never automates operator recovery.
- `STORAGE_UNUSABLE` does not erase or replace an invalidated enrolled identity. Repair/reset is not
  silently folded into enrollment. This preserves the no-unintended-fallback rule.

## Wire compatibility

- Fixed production root: `https://agent-pad.delo.sh/` (`AgentPadPolicy.URL`), independent of dev-page URLs.
- All native operations are JSON POSTs to `/api/auto-enrollment/{begin,confirm,status,redeem}`,
  with no Origin, bearer/operator authorization, query, redirect following, cookies or automatic
  connection-failure retries. Responses are bounded to 4096 bytes and calls to five seconds.
- Begin sends canonical unpadded base64url P-256 DER SPKI as `public_key`.
- Proof is canonical unpadded base64url SHA256withECDSA DER, signing ASCII
  `holocene-auto-enrollment-v1\ncreate\n<request_id>\n<challenge>` or the same with `redeem`;
  no final LF. Request id is lowercase 32-digit hex, challenge is canonical 32-byte base64url,
  expiry is Unix milliseconds. Confirm supplies a new challenge and eight-digit code.
- Only redeemed `install_id == "auto-" + request_id` and a valid credential are accepted. The
  bounded flat protocol codec rejects wrong JSON types, duplicates, nesting and trailing input.
- HTTP 401/403 deny; 404 is unavailable ingress; 429/503 permit deliberate retry/status verification.
  Redirects/HTML, malformed JSON or unexpected protocol states never become credentials.

## Verification

Detailed transient logs and synthetic-only proof fixtures:
`$TMPDIR/holoc107-verification`
(this session: `/home/delorenj/.claude/tmp/holoc107-verification`).
No scratch was placed under `/tmp`. Dependency directories were copied from the main checkout
without modifying their originals. Gradle module/wrapper caches were copied into this scratch tree;
the final native checks use an isolated Android user home and synthetic debug signing only.
All build/check jobs ran through `heavy` (it reported systemd unavailable and used its nice/ionice fallback).

From the worktree root:

```bash
heavy pnpm --filter './packages/**' -r build
heavy pnpm --filter @holocene/api typecheck
heavy pnpm --filter @holocene/web typecheck
```

The three commands ran in one `heavy bash` wrapper, recording each command's actual exit:
**0 / 0 / 0**. Logs: `packages-build.log`, `api-typecheck.log`, `web-typecheck.log`,
with matching `.exit` receipts. pnpm warned about unresolved `${NPM_TOKEN?}` in the user npm
configuration; no token was resolved/printed and the checks succeeded.

Final native command (from `apps/auto`):

```bash
heavy env \
  -u HOLOCENE_AUTO_DEVICE_ID -u HOLOCENE_AUTO_DEVICE_SECRET \
  -u HOLOCENE_AUTO_RELEASE_KEYSTORE -u HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD \
  -u HOLOCENE_AUTO_RELEASE_KEY_ALIAS -u HOLOCENE_AUTO_RELEASE_KEY_PASSWORD \
  GRADLE_USER_HOME="$TMPDIR/holoc107-verification/gradle" \
  ANDROID_USER_HOME="$TMPDIR/holoc107-verification/android-user" \
  ANDROID_HOME="$HOME/Android/Sdk" \
  ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug \
    --no-daemon --max-workers=4 --console=plain
```

Terminal no-injection result: **exit 0**, **277 tests**, zero failures/errors/skips,
all three Gradle tasks successful in 29 seconds (`native-play-terminal.log` / `.exit`).
Lint has 20 warnings on existing areas and none on the new classes; no errors.
The generated debug BuildConfig was read back and asserted to have empty device id/secret, without
printing values. The final APK is only a debug build in the worktree, not an installation/release.
Earlier post-repair executions also completed all three tasks with **exit 0**, initially 276 unit tests.
The first execution exited **1**, with seven newly added fixture tests failing because MockWebServer
advertised `localhost`. The transport correctly refused anything except explicit fixture `127.0.0.1`;
correcting the fixture, not relaxing production trust, fixed those failures.
No test was cancelled. No actual Android instrumentation was run.

An additional actual build-injection variant ran before the final no-injection build:
the same sanitized environment/isolated homes, with
`HOLOCENE_AUTO_DEVICE_ID=holocene-auto` and
`HOLOCENE_AUTO_DEVICE_SECRET="synthetic-sideload-$(printf 's%.0s' {1..40})"`,
and Gradle task `:app:testDebugUnitTest`. It completed in 24 seconds, **exit 0**,
**277 tests**, zero failures/errors/skips. That variant's real `BuildConfig`/`fromBuild()` value
fed the shared resolver and both authenticated clients, then lost precedence to the enrolled fixture.
Only that clearly synthetic value can be sent by the build-injection transport test; it refuses
any unexpected non-synthetic injected value. Receipts: `native-synthetic-sideload.log` / `.exit`,
`native-synthetic-sideload-summary.json`, and a preserved `native-synthetic-sideload-results/` JUnit copy.

`AutoEnrollmentTest` supplies ten JVM tests covering Play-like absence and sideload fallback,
both real authenticated HTTP clients before/after enrollment and after fake restart,
P-256 SPKI/DER proof verification, pending/approval/success/denial/expiry, transient transport and
issuance-readiness retries, lost confirm/redemption replies, no duplicate mint, storage rollback,
corruption/key loss/invalidation, no unsafe fallback, missing proof key, malformed redemption,
redirect rejection, response/deadline bounds and strict schema/transcript validation.
Android storage/identity implementations compile into the debug APK; the JVM store/key doubles are
**not** proof of AndroidKeyStore, Android atomic-file behavior, actual process restarts or Play delivery.

Additional cross-language check:

```bash
# Files live only in $TMPDIR/holoc107-verification.
# NativeProofFixture.java calls the compiled native EnrollmentProof transcript and JCE P-256 signing.
javac -cp "$NATIVE_CLASSES:$KOTLIN_STDLIB" -d "$SCRATCH" "$SCRATCH/NativeProofFixture.java"
java -cp "$SCRATCH:$NATIVE_CLASSES:$KOTLIN_STDLIB" NativeProofFixture > "$SCRATCH/synthetic-proof.json"
node "$SCRATCH/verify-server-proof.mjs" "$SCRATCH/synthetic-proof.json"
```

Exit **0**. The Node script imports the **actual read-only HOLOC-105 proof module** at the specified
candidate HEAD. It accepts native transcript/SPKI/create/redeem DER signatures and rejects cross-purpose
replay. Only an ephemeral synthetic JCE key was used; no private key was exported. Logs:
`cross-language-proof.log` / `.exit`. This verifies the proof contract, not an enabled issuer or registry.

## Remaining acceptance boundary

- HOLOC-105 is unlanded and intentionally issuance-fail-closed on its registry-owner contract. Native
  ingress at the pinned HTTPS origin (including exemption from interactive edge sign-in) is unproven.
  No request to a real enrollment endpoint was made. Server/ingress enabling is outside this change.
- No safely isolated Android rig was supplied or used. AndroidKeyStore persistence/invalidation and
  true installed restart behavior remain unverified on Android.
- Genuine Play delivery, moving Honda/wheel/speech acceptance, HOLOC-108 UI and installed parity belong
  to the parent. No simulated installer attribution was used or counted.
- No release/version config, manifest, server/web source, `build_hub_aab.py` check or permissions changed.
- Generated untracked/ignored dependency, declaration, Gradle/lint/test and debug build outputs remain
  in this worktree/scratch; they are not owned source changes and must not be committed.
- Independent supervisor review is still required. No advisor tool/command was available in this
  carrier; no second coding/review agent was spawned.

## Owned paths for supervisor review/commit

```text
apps/auto/DEV.md
apps/auto/HOLOC-107-native-enrollment.md
apps/auto/app/src/main/java/sh/delo/holocene/auto/AgentPad.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/AndroidAutoCredentials.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoCredentials.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoEnrollment.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoEnrollmentTransport.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/DeviceCredential.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/PadDigestClient.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/SessionFocusClient.kt
apps/auto/app/src/test/java/sh/delo/holocene/auto/AutoEnrollmentTest.kt
apps/auto/app/src/test/java/sh/delo/holocene/auto/DeviceCredentialTest.kt
```
