# HOLOC-74 durable handback — unfinished local candidate

Implementation candidate: `53af1d76630b2060dbc25c32b0a279fcb8af761b`, branch `holoc-74-launcher`, worktree `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-74-launcher`.

Authority: live HOLOC-74 description and latest credential comment explicitly authorize a tested isolated local candidate only. No push, merge, gallery upload/publication, deployment, restart, device installation or mobile release hub invocation occurred. Installed icon remains undone. Never infer publication permission from this checkpoint.

## What changed / ownership

The candidate changes only the two application icon attributes in `apps/auto/app/src/main/AndroidManifest.xml`, named `ic_auto_*` drawables, `ic_launcher*` mipmaps, and `apps/auto/icon-source/` plus `apps/auto/icon-evidence/holoc-74/`. The implementation commit enumerates every path. Shared main and HOLOC-51's worktree were untouched. HOLOC-51 was inspected live and its dirty Kotlin/Agent Pad/API/inbox scope excluded from this worker's ownership; this isolated icon slice does not incorporate its unfinished changes. Package, version, permissions, host/installer restrictions and application behavior are unchanged by this slice.

One original fal-ai/flux/schnell square image is retained with sanitized prompt/model/seed/hash receipt. Earlier Ideogram attempt returned HTTP 402; its response body was not retained, so no error text or cause is claimed. Do not repeat generation or invent that missing body. The generated image was manually simplified to the editable vector used by launcher resources.

## Actual verification

- Implementer ran resource compilation, lint, unit tests and debug APK assembly successfully.
- Independent resource reviewer reran `./gradlew :app:processDebugResources :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --console=plain --no-daemon --rerun-tasks` from `apps/auto`: BUILD SUCCESSFUL, all 49 tasks executed. Logs and exact results are in `resource-review*.log` / `resource-review.md`.
- Lint: zero errors, 22 warnings. Eleven are icon-related (legacy shape and obsolete qualifier), documented by the reviewer; no blocking code/resource finding.
- APK inspected using aapt: application icon and roundIcon resolve to adaptive resources; foreground/background/monochrome plus legacy density pairs packaged. All ten PNGs match source byte-for-byte; 38 evidence/resource hashes match. Independent rebuilt APK SHA256: `91d82fa2a32f7b7be488d9fc8694a029b1aef02acadefbacb8f6b2dc07a4d2b1`.
- Candidate diff check passed. No unrelated source changes made.
- Independent design review is BLOCKED, not PASS: images supplied through delegation were exposed only as paths. No functioning pixel-inspection capability was available. No source/OCR/geometry claim substitutes for visual acceptance. `design-review.md` preserves exact image hashes and each unresolved gate.

## Remaining / blocker / next owner

Owner: Holocene PM must route the existing candidate to an independent reviewer with functioning vision input. No owner taste sign-off is needed. Actual-pixel acceptance remains open for recognition at 32/48 px, circle and rounded-square masks, light/dark surrounds, monochrome, contrast, clipping, originality against parent and optical polish. AC4 is therefore not complete; do not close the ticket or claim installed delivery.

Executable next step: from this worktree run `git show --stat 53af1d76630b2060dbc25c32b0a279fcb8af761b` and give a vision-capable independent reviewer the preserved `pixel-sheet.png`, `mark-review.png`, `provider-review.png`, `reference-review.png` in this evidence directory together with `design-review.md`. Prerequisite: working actual-image input, not merely path access. Have that reviewer write a separate exact-hash verdict. A repair must be worker-owned, followed by checks and renewed independent review. Keep this worktree and branch regardless of the hold. Publication and mobile installation remain separately unauthorized.

Project-memory recall was attempted but Hindsight rejected authentication; no memory write is claimed. This durable local record, committed source candidate, reviewer verdicts and Plane hold are the handback instead.
