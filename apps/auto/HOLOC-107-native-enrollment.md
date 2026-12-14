# HOLOC-107 status-proof delta — independently accepted source

2026-12-12. Independent specification and quality reviews accepted exact candidate
[`a2cc92be906a9db1db89a4d8aa2a995e717c5694`](https://github.com/delorenj/holocene/commit/a2cc92be906a9db1db89a4d8aa2a995e717c5694).
Their preserved reports are [specification](reviews/holoc-107/holoc-107-spec-final.md)
and [quality](reviews/holoc-107/holoc-107-quality-final.md); earlier returned reviews
remain in the same directory as historical evidence. The PM reran both sanitized
native variants, unit/lint/debug app and test APK gates, API/web typechecks, and the
quality reviewer's composed recovery and proof-negative fixtures: all exited 0.
Each unit variant retained 297 tests with zero failures, errors or skips. Native
lint retained 20 warnings and zero errors; pnpm emitted the existing unresolved
NPM_TOKEN configuration warning. Android storage was unchanged, so the real
AndroidKeyStore distinct-process evidence below is carried forward, not rerun.
This accepts source delivery, not live enrollment, a mobile release or Play/Honda
integration. HOLOC-108 owns the native presentation/driving action; HOLOC-103 owns
the remaining integrated distribution and live-ingress proof.

The native status-PoP delta targets the accepted immutable
[HOLOC-105 protocol](https://github.com/delorenj/holocene/blob/49341b28d47b4e01bfe79851aec4f82d00956314/apps/api/auto-enrollment-proof.md#identity-bound-read-only-status-polling).
The earlier blocker below is historical. The native controller signs with its persisted
request identity and current encrypted challenge; status requires the proof in transport.
Uncertain issuance remains closed on expiry, 404, signing failure and invalid status;
only a same-request recovered response to the key-authenticated status call permits deliberate reset. Repeated status
proofs authenticate reads, not response freshness. The previous Codex carrier failed;
this is an explicitly authorized replacement Hermes worker, not a successful Codex turn.

- Merged `origin/main` (`29d6b0fc41592234e271963f0537b35d72d337a7`), including
  immutable server `49341b28d47b4e01bfe79851aec4f82d00956314`, in the existing branch.
- Post-merge full native `--rerun-tasks`: synthetic sideload unit exit 0, **297 tests**;
  empty-build unit/lint/debug app and test APK exit 0, **297 tests**, 0 failed/errors/skipped
  in each (33 suites each). Lint 0 errors/20 warnings. Final empty BuildConfig fields
  checked empty. Separate XML, logs and exit files retained at
  `/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc107-status-pop-20261212/`;
  exact sanitized commands are `gates.sh`. First attempt failed one lost-key phase
  assertion (297 tests, 1 failed) and is retained in `attempt1/`; classified permanent
  signing failure without clearing uncertain custody, then reran both variants.
- Actual native controller/loopback transport joined to store, proof and fence blobs
  byte-matched to 49341b2, with synthetic issuer/registry/cipher: exit 0, lost reply,
  native and SQLite-store reconstruction, post-TTL operator recovery, signed status,
  reset, reconstructed native controller and fresh enrollment (2 begins, 2 redemptions,
  1 revoke). `joined.py`, `joined.log`, `joined.exit`, `server.log` and fixtures retained
  at the same scratch root. Store reconstruction is not a separate server OS process.
- Actual immutable store rejects old-challenge, create/redeem-purpose, wrong-key,
  wrong-request and missing status proofs with 400; valid challenged and replayed pending
  proofs accepted. `negative.mts`, `negative-loader.log`/`.exit` retained. Initial plain
  Node strip-only and tsx CLI attempts failed; `node --import` tsx loader succeeded.
- Prior API-36 actual AndroidKeyStore persist/reopen evidence remains unchanged; storage
  was not modified or re-exercised. Synthetic fixture is not live ingress, owner registry,
  vault, Google approval, Android network, hardware, Play or Honda evidence. HOLOC-108 UI
  and HOLOC-103 release integration remain separate. The exact source candidate passed
  independent specification and quality review; the PM repeated the final gates above.
  No mobile deployment or live enrollment was performed. Historical runtime reports
  are preserved byte-for-byte under `reviews/holoc-107/`.

---

# HOLOC-107 repair R2 — supervised review checkpoint

2026-12-12. Hermes performed this bounded repair directly in the same worktree after the
same Codex session `01a26af5-aebd-74f0-9d5a-670550f9c5e9` failed twice with terminal
exit 1 / `turn.failed: Quota exceeded` during pre-sampling compaction. This is **not** a
successful Codex repair. The private quality/spec re-reviews of `8bd9e739fbb0f48db8354b0fb3c26c3cbe7dec83`
returned it; independent review of this new checkpoint is still required.

- Every durable record read now confirms the existing inode and its directory with successful
  fsync before consuming bytes; a failed final journal rename/dirsync cannot be interpreted as
  committed merely because cache is readable. Confirmation failure denies credential admission and
  controller completion. Reset propagates this specific durability failure instead of treating an
  unconfirmed valid payload as corrupt and deleting it. JVM and Android fault tests cover both
  sides of final ENROLLED rename/directory sync, fresh stores/controllers, failed recovery file
  and directory sync, successful recovery, and refusal to reset a valid unconfirmed payload.
- **Native final gates:** synthetic-sideload unit run exit 0; no-injection unit/lint/debug app
  and test APK run exit 0, 78 tasks (21 executed). Final no-injection JUnit XML: **297 tests,
  0 failures/errors/skips**; lint: 20 warnings, 0 errors. The synthetic run executed the same
  297-test suite successfully; its XML was overwritten by the subsequent no-injection run.
  API/web gates were not rerun; parent holds earlier results.
- **Android:** isolated owned AOSP API-36 emulator, private adb and private network namespace,
  debug app/test APKs only. Persist PASS 7 checks (PID 1859), force-stop, reopen PASS 72 checks
  (PID 1969); instrumentation code -1 each and rig exit 0. Fresh stores exercise AndroidKeyStore
  and actual Android filesystem wrappers with injected before/after faults. Owned emulator and
  private ports were stopped. This is not physical power loss, hardware/StrongBox, Play, Honda,
  biometric invalidation, live credential or deployed-ingress evidence. The emulator itself logged
  a crash-database location under `/tmp/android-delorenj` despite the supplied scratch TMPDIR;
  no deliberate fixture or probe was written there.
- **HOLOC-105 immutable integration:** `origin/holoc-105-enrollment` was verified at
  `baee525ddb23c73b0bb0312098ee4f3078e4e957`. Extracted committed store/proof/fence blobs to
  scratch, not its dirty worktree. Real native controller + real loopback transport + actual store
  with synthetic issuer/registry and operator-only fixture completed lost redemption response,
  restart, operator recover after TTL, `recovered` status, reset, restart and new enrollment;
  exit 0, 2 begins / 2 redeems / 1 revoke. Synthetic cipher and in-memory server DB do not
  establish the server owner's fence/registry/vault production acceptance. The older pinned
  `9830792...` still masks recovered after TTL; branch landing/deployment remains an external gate.
  Separate compiled-native JCE to immutable 105 proof verification exit 0; cross-purpose replay
  rejected. An initial joined fixture failed after advancing only server time, then passed after
  advancing the synthetic client clock too; an initial proof run failed on Java 21/17 class-version
  mismatch, then passed with `javac --release 17`.
- Scratch receipts: `$TMPDIR/holoc107-r2-rig/{rig.sh,persist.log,reopen.log,exit,app.apk,test.apk,JoinedRecovery.java,joined-server.mts}`;
  app/test APK SHA-256 respectively `590f49d9ed141f2109f29461c398227dfe44ae96bd42998aa239aa03f282dd1c`
  and `c8000ac61329f54130a47b42083ed6b180e9f6a57a91b041309a9ec3efe8f84e`.
  Frozen reviewer reports/probes are untouched. No main landing, release, live enrollment, vault,
  credential, server/web source, board, deployment or service change was made.

---

# HOLOC-107 repair R1 — supervised review candidate

## Status and authority

2026-12-12. Repairing reviewed candidate **34b437651ad4036c2d132486285a05da8400aee3** on
`holoc-107-native-enrollment` in the same worktree. This repair follows that reviewed commit;
its exact checkpoint is identified by git history. No other agent or worktree was created.
Only native source/tests and this document/DEV.md changed. Reviewer reports and frozen probes are
untouched. No server/web, build_hub_aab check, release/version config, SDK installation, board, live
credential/vault, real enrollment, main landing, deployment or production service change occurred.
The only install/force-stop was a debug target/test pair on the newly created isolated scratch AVD
explicitly authorized for this repair. No shared AVD/device/adb server was changed.

**Prior verdicts are not superseded acceptance:** `runtime/holoc-107-spec-review.md` is **RETURN**;
`runtime/holoc-107-quality-review.md` is **REQUEST CHANGES** against 34b4376. The supervisor reproduced
three quality defects. Their findings are incorporated below; independent re-review is still required.
The previous candidate report is preserved verbatim as historical, rejected-candidate evidence at the end.

## Neighboring level and repair decisions

All Auto native private consumers, not Wingman only (`belsky-doctrine`). No parked restriction or new
UI is introduced (`nothing-parked-only`); HOLOC-108 still owns presentation and wheel/voice actions.

1. **Explicit recovery instead of permanent denial or implicit deletion.**
   `resetDamagedIdentity()` first refuses known-valid credentials and unresolved `UNCERTAIN`/`RECOVERY`
   issuance. It durably publishes `RESETTING`, then deletes damaged encrypted payload/AES material and
   rotates the signing alias, finally publishing re-enrollment readiness. Every step is retryable after
   process death; an incomplete reset remains closed. The fallback-eligibility bit survives the reset:
   never-enrolled sideloads regain their original fallback only after safe reset completion; previously
   enrolled installs remain denied until re-enrollment, never silently becoming the legacy identity.
   Known completed-but-unusable install ids are retained as native recovery handles, not implicitly
   revoked. Proof alias wrong-type/loss/permanent invalidation is distinct from transient provider
   failure; transient failure does not silently rotate a key or damage sideload fallback.
2. **Durable custody BEFORE possible redemption.**
   Production uses an independently durable, non-secret custody journal plus a persistent `.seen`
   presence marker and encrypted payload. The marker prevents journal loss after a completed reset
   (when no AES key/payload remains) from masquerading as a fresh install. Interrupted first-time
   initialization has a distinct pre-effect marker and an explicit repair path. The journal records
   request id, stage, server expiry, fallback eligibility, bounded prior handles and encrypted-payload
   digest. Pending code/challenge and bearer are encrypted; proofs/private keys are never serialized.
   `UNCERTAIN` is committed before redeem can be dispatched. All post-dispatch failures, including
   malformed/truncated/invalid-UTF8/invalid-credential HTTP 200, keep that identity and require status
   reconciliation. Local credential write failure does not roll back or erase issuance custody.
   Process reconstruction restores pending/uncertain state without networking; `start()` cannot erase it.
   Keyed compare-and-publish guards prevent a late response from overwriting another controller's
   explicitly recovered/reset/new transaction. Production completion uses `installRedeemed(id, ...)`,
   not the pristine direct-install test seam. The old two-argument store constructor remains only for
   same-process in-memory reviewer/JVM fixtures and explicitly rejects durable/Android records without
   an explicit journal; production and real-I/O tests always use durable journals/presence records.
3. **Server-authoritative, bounded-skew expiry.**
   Begin accepts server expiry within a five-minute clock-skew allowance around the ten-minute TTL
   (`expiry - deviceNow` from -300,000 through 900,000 ms); implausible bounds are rejected before confirm.
   Local wall-clock expiry never skips status reconciliation. The server determines expiration and
   whether an approved request can still redeem. Tests cover clocks ahead/behind by 20 seconds and
   four minutes, implausible skew, server-expired requests, and retained issuance beyond local expiry.
4. **One request admission/transition gate.**
   Both real HTTP transports resolve/create/register their call under the same epoch lock as custody
   publication/reset. Host admission callbacks run before selection; later transitions cancel the lease.
   HTTP is never executed while holding the custody lock. No unsynchronized check is treated as the
   commit boundary. A transition cancels admitted calls even before execution, discards their responses,
   and never retargets/retries them under another bearer. Already-dispatched bytes can still reach a
   server: cancellation cannot undo their remote effect. Digest now uses the same cancellable OkHttp
   call model as focus, preserving origin/path, size, redirect and whole-call deadline restrictions.
   Composed tests commit via the controller during real client admission, mutate after focus selection,
   deny after reset, and cancel delayed in-flight calls without deadlock.
5. **Reported durability, not cached readback.**
   Read SDK `sources/android-35/android/util/AtomicFile.java`, especially `finishWrite` 172–187 and
   rename 338–352. It logs sync/close/rename failures; the old catch could not establish durability.
   `DurableCredentialRecord` now explicitly writes/syncs/closes the temporary file, atomically renames,
   then syncs the containing directory. Android uses public `Os.open`/`Os.fsync`/`Os.close`; unsupported
   or failed directory sync is an error, not a degraded success. The custody marker/intent is durable
   before destructive reset or possible remote effects, and ENROLLED publication follows acknowledged
   payload durability. Real filesystem tests inject failures before/after actual sync, close, rename
   and directory-sync operations. Real Android tests inject post-operation failures through the same
   wrapper with Android directory operations. Readable cache alone cannot report COMPLETE.
6. **Actual Android provider proof, not merely a JVM fake.**
   A fresh stock API-36 AOSP x86_64 scratch AVD executed actual AndroidKeyStore P-256 signing, AES-GCM
   storage/reopen across different app processes, key deletion/replacement, proof-alias wrong-type
   recovery, interrupted reset and actual-wrapper durability fault handling. Details below.

### Important protocol/recovery boundaries

- Read-only HOLOC-105 remains at `9830792d76b0344c295615e26c4d9287c62f7334`. Its issuance is still
  fail-closed; HTTPS ingress at the pinned Agent Pad origin is not enabled/proven by this work.
- Confirm rotates its challenge and status does not return it. A lost confirm response is preserved
  as a pre-issuance request requiring explicit reset/new start, never blind confirm replay.
- Status retains `redeemed`, `failed`, `issuing` beyond expiry, but masks `recovering`/`recovered` as
  `expired` after expiry. Therefore expired/not-found/malformed status CANNOT clear uncertain issuance.
  Such rows retain their native handle and remain closed to reset/new start. A direct authoritative
  `recovered` response can make a reset eligible; no native operator token or `/recover` call exists.
- The server intentionally refuses recovery of `issuing`/`failed` without a future ownership fence.
  Local reset never purports to revoke remote orphans. The native-only handle (including prior known
  issued identities after damaged-local reset) is for a future authorized operator path, not a bearer.
- Missing/corrupt managed custody cannot establish whether an effect occurred. It fails closed and
  cannot be repaired by deleting evidence. Restoring authoritative custody/operator investigation is
  required; hypothetical legacy unjournaled records are not silently erased or migrated.
- Prior handles are bounded to 16; capacity refusal preserves evidence instead of evicting identities.
  There is no new background clock, startup network, permission dialog, JavaScript API or parked gate.

## Verification workspace and commands

All authored repair scratch/logs/AVD/cache/fixtures use this explicitly selected root, not inherited TMPDIR:

```text
/home/delorenj/.hermes/profiles/holocene-pm/cache/scratch/holoc107-repair-20261212
```

Below, `S` means that full path. Long builds/AVD invocations used `heavy`; this shell reports systemd
unavailable and `heavy` uses its nice/ionice fallback. Gradle uses at most four workers; the AVD uses
two vCPUs and 2048 MiB. SDK images were used read-only; no SDK download/update or shared AVD was performed.
The dependency/wrapper cache was copied into the explicit scratch root before offline verification.
API/web typechecks were **not rerun**, as instructed: parent retains their existing passing evidence and
this source repair is exclusively native. That is not a new typecheck execution claim.

From `apps/auto`, both variants use an `env` clearing all six HOLOCENE_AUTO device/release signing inputs,
then set only:

```bash
TMPDIR="$S/tmp"
JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$S/tmp"
GRADLE_USER_HOME="$S/gradle"
ANDROID_USER_HOME="$S/android-user"
ANDROID_HOME=/home/delorenj/Android/Sdk
```

No-injection command:

```bash
heavy env -u HOLOCENE_AUTO_DEVICE_ID -u HOLOCENE_AUTO_DEVICE_SECRET \
  -u HOLOCENE_AUTO_RELEASE_KEYSTORE -u HOLOCENE_AUTO_RELEASE_KEYSTORE_PASSWORD \
  -u HOLOCENE_AUTO_RELEASE_KEY_ALIAS -u HOLOCENE_AUTO_RELEASE_KEY_PASSWORD \
  TMPDIR="$S/tmp" JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=$S/tmp" \
  GRADLE_USER_HOME="$S/gradle" ANDROID_USER_HOME="$S/android-user" \
  ANDROID_HOME=/home/delorenj/Android/Sdk \
  ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleDebugAndroidTest \
    --init-script "$S/android-instrument.init.gradle" --continue --offline --no-daemon \
    --max-workers=4 --console=plain
```

The synthetic sideload run uses only `:app:testDebugUnitTest`, the same isolated/sanitized environment,
and **only** synthetic `HOLOCENE_AUTO_DEVICE_ID=holocene-auto` plus
`HOLOCENE_AUTO_DEVICE_SECRET="synthetic-sideload-$(printf 's%.0s' {1..40})"`.
The final no-injection run restores/asserts empty device id/secret fields without printing them.
The verification-only init script selects the custom instrumentation runner in AGP `finalizeDsl`;
no tracked manifest/build/version/release configuration changed.

### Terminal results (repair R1)

Final post-CAS results, actual terminal exits:

| Check | Exit/result |
| --- | --- |
| Synthetic build-injected sideload unit run | **0**, 295 tests, 0 failures/errors/skips, 33 seconds |
| No-injection unit/lint/debug app/debug test APK invocation | **0**, 295 tests, 0 failures/errors/skips, 36 seconds |
| Lint | Successful; 20 warnings, none in the new/changed custody classes, no errors |
| Android `persist` | **PASS**, 7 actual Android checks; instrumentation success code -1, PID 1796 |
| Android `reopen` after force-stop | **PASS**, 38 actual Android checks; success code -1, PID 1928 |
| Isolated Android owner harness/cleanup | **0**, owned emulator absent and private ports no longer listening |
| Actual read-only HOLOC-105 Node proof module check | **0**, native/JCE proofs accepted; cross-purpose replay rejected |
| Frozen quality/spec replay | **1 / 1**, unchanged assertions require the old bugs; both compile (see below) |
| `git diff --check` | **0** |

The carrier's app/test APK SHA-256 values matched the exact pair installed on the isolated rig. Its final
BuildConfig was asserted empty for both device credential fields without rendering either value.
Earlier 294-test/pre-CAS passing checkpoints and Android run are retained separately; the 295-test
results and final Android receipts above supersede them. No tests were cancelled. After the carrier exited,
the supervisor independently reran the no-injection unit/lint/debug app/debug test APK tasks with
`--rerun-tasks`: exit **0**, 78 tasks executed; the rebuilt APKs were not reinstalled.

Receipts are `logs/native-final-sideload.log`/`.exit`, `logs/native-final-empty.log`/`.exit`, preserved
`junit-sideload/` and `junit-empty/`, `logs/android-persist.log`, `logs/android-reopen.log`, `logs/rig.exit`,
`logs/verified-summary.json`, and `logs/android-apk-sha256.txt`.

Earlier repair failures are retained, not relabelled passes: initial compile exited 1 because public
SDK OsConstants does not expose O_DIRECTORY (fixed with checked readonly directory open); first full
repair run exited 1 on one journal-corruption classification regression (fixed to STORAGE_UNUSABLE).
Other completed native repair checkpoints exited 0. No tests were cancelled.

### Frozen reviewer probes, unchanged

Both source probes compile against the repaired API. Quality's original `run.sh` and source were copied
byte-for-byte into the owned mirror `S/probes/holoc107-quality/`, because its javac output directory is
otherwise the frozen reviewer directory. No original report/source/assertion/class output was overwritten.
Spec source was compiled read-only into `S/probes/spec-classes/`. Original report/probe hashes are
recorded/checked separately.

- **Quality replay exit 1:** `AssertionError: race not reproduced` at unchanged line 44, which explicitly
  requires the vulnerable fallback header. It now aborts before its later old-bug assertions. This is
  not a green quality verdict; dedicated new composed tests cover recovery/malformed replies too.
- **Spec replay compile 0/run 1:** it observes recovery identity surviving reconstruction, `start()`
  refusing a new begin (`total begin calls=1`), and a 20-second lagging clock producing PENDING, then
  fails its unchanged assertion requiring INVALID_RESPONSE at line 41. Its repeated `start()` calls
  still refuse damaged keys by design: it does not invoke the new deliberate reset seam.
- Logs: `logs/frozen-quality-replay.log`/`.exit`, `logs/frozen-spec-replay.log`/`.exit` and compile log.
  These assertions encode the rejected behavior; they were not edited to manufacture passes.

### Cross-language proof check

`NativeProofFixture.java` calls the compiled native transcript and JCE P-256 signing; its JSON is piped
straight to Node stdin (no proof/bearer plaintext file). The Node script imports the actual read-only
HOLOC-105 proof module and checks SPKI/create/redeem signatures and rejects cross-purpose replay.
`javac`, Java/Node pipeline: **exit 0**, `logs/final-node-proof.log`/`.exit`. Ephemeral synthetic JCE key
only, no private-key export or real request/credential/vault. This is proof-contract verification, not
an enabled issuer/registry/ingress integration pass.

### Isolated real Android execution

- Stock installed `system-images;android-36;default;x86_64`, Android 16/API 36, under a freshly created
  `S/avd/HOLOC107_Isolated_20261212.avd`. Source SDK images read-only, no downloads/SDK changes.
- Unprivileged user namespace mapping was denied; an existing authorized sudo capability created a
  disposable network namespace, enabled only its loopback, then dropped execution to delorenj.
  `logs/netns-routes.txt` is empty. No host interface/routing/permission change was made.
- `env -i`, private HOME/ANDROID_USER_HOME/ANDROID_AVD_HOME/TMPDIR/cache; private adb 5097, emulator
  console/adb 5582/5583, authenticated grpc 8592. No host adb keys, accounts or shared userdata imported.
- Headless, no audio/input/output, no snapshots/storage, cold fresh owned userdata. No Activity or mic
  launched, no runtime permission granted; final dumpsys shows RECORD_AUDIO `granted=false`.
- Only freshly built **debug** app/test APKs installed normally; no release or fake Play attribution.
  `persist` validates actual provider signing/encrypted custody and strict same-id completion. A force-stop
  separates `persist` and `reopen`; the second runner verifies a different PID, same stored credential
  and proof alias, then actual key deletion/replacement, corruption, invalid proof alias/reset, interrupted
  reset, and four real-wrapper post-I/O durability faults. No native network transport may run in it.
- Bounded owner-only cleanup stops only this emulator PID and private adb server. Logs and scratch AVD
  remain for evidence. No shared adb/emulator was killed. `rig.sh` and init script are retained in S.
- Harness failures are retained: initial scratch HOME was inadvertently root-owned (adb exit 134;
  replaced those empty owned directories as the normal user, no permission changes); first test install
  failed to select the runner because early DSL assignment was overwritten (fixed via finalizeDsl);
  next persist passed seven real checks but host pretty-output parsing exited 1 (fixed with `am -r`).
  `logs/android-attempt1/`, `logs/android-attempt2/` and home-error receipt retain those outcomes.
  A pre-CAS positive run is retained in `logs/android-pre-cas-success/`; the final current APK pair
  was then reinstalled on freshly wiped **owned scratch** userdata and both phases passed again.
- **Not proven:** physical hardware/StrongBox, biometric KeyPermanentlyInvalidatedException, actual media
  power loss, OS reboot durability, every Android version/filesystem, Play trust, Honda movement or
  installed production parity. Actual provider key deletion/replacement and controlled I/O faults are
  not labelled hardware/biometric failure or physical power-loss proof. HOLOC-108/UI remains parent-owned.

## Repair-owned paths

```text
apps/auto/DEV.md
apps/auto/HOLOC-107-native-enrollment.md
apps/auto/app/src/main/java/sh/delo/holocene/auto/AndroidAutoCredentials.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoCredentials.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/AutoEnrollment.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/DurableCredentialRecord.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/PadDigestClient.kt
apps/auto/app/src/main/java/sh/delo/holocene/auto/SessionFocusClient.kt
apps/auto/app/src/test/java/sh/delo/holocene/auto/AutoEnrollmentTest.kt
apps/auto/app/src/test/java/sh/delo/holocene/auto/DurableCredentialRecordTest.kt
apps/auto/app/src/androidTest/java/sh/delo/holocene/auto/NativeEnrollmentInstrumentation.kt
```

---

<details>
<summary>Historical rejected 34b4376 candidate evidence (verbatim, not current repair behavior)</summary>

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

</details>
