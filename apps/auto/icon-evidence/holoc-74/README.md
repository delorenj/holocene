# HOLOC-74 local candidate (not released)

Branch/worktree: `holoc-74-launcher` / `.worktrees/holoc-74-launcher`. This is a local-only checkpoint. Do not install, publish, merge, upload or deploy on the strength of this evidence. The installed launcher remains **UNDONE**.

## Originality and construction

A single `fal-ai/flux/schnell` square PNG generation is preserved at `../icon-source/fal-original.png`, SHA-256 `41b816cd43db32f1ca574146620db0ebb88818f530459b79d746782e33ad1b0c`. Sanitized model, prompt, parameters, seed and provider host: `../icon-source/provider-receipt.json`. Ideogram v3 was attempted first and returned HTTP 402 (no image, response body not kept). No further generation occurred.

The generated H-like architectural silhouette was **manually simplified and redrawn** in `../icon-source/auto-mark.svg`. Android vector paths in `app/src/main/res/drawable/` use that edited contour, rather than embedding the provider raster. Geometry differs from parent `design/project/assets/Logos/33god-mark.svg`; inspect the actual pixels to confirm. Proposed Auto-only palette: cream `#f1f0eb`, wine `#681f34`. The web's current accent `#bb2d14` is vermilion, not wine. The maximal contour radius is 31.24 within the 33-unit safe circle of the 108-unit adaptive canvas. This proves geometry only, not perceptual quality.

## Review input

- `pixel-sheet.png`: 32/48px in circle and rounded-square masks, on both light and dark surrounds, color and themed monochrome. Top-left of each cell is **actual size**; adjacent enlarged rendering uses nearest-neighbor solely to expose pixels.
- Individual 16 `32-...png` / `48-...png` files: exact dimensions at a 108-to-72 launcher viewport mapping. The monochrome previews **simulate OS tint**; no launcher/device screenshot or actual theme behavior is claimed.
- `auto-mark-large.png`, `provider-original.png`, `parent-reference.png`, and bounded `*-review.png`: candidate, generation, and parent side by side for independent originality/polish review.
- `hashes.json`: SHA-256 for each generated resource and PNG, relative to `apps/auto`. Generate/check with `python3 apps/auto/icon-source/render.py` from the worktree root; this rewrites ONLY the owned icon paths and review images.

Independent **design** review: originality against parent and generated source, crisp recognition at real 32/48px sizes, contrast, mask clipping, centering, color polish. Independent **code/resource** review: adaptive XML paths/monochrome behavior, legacy densities, application icon and roundIcon, compiled APK mapping, restrictions preserved. Neither independent verdict has been obtained by the implementation worker; the parent owns dispatch, reviewers own verdicts. Source/ASCII inspection and hash checks are not visual acceptance.

## Checks observed

`apps/auto/./gradlew :app:processDebugResources :app:lintDebug :app:testDebugUnitTest :app:assembleDebug --console=plain --no-daemon` succeeded: **49 actionable tasks, 49 executed, BUILD SUCCESSFUL in 1m 2s**. Existing `MainActivity.kt:883` deprecated override warning, untouched. `aapt dump badging` on `apps/auto/app/build/outputs/apk/debug/app-debug.apk` reports package `io.automaticai.holocene`, versionCode 13, versionName `0.2.11-internal`, icon `res/mipmap-anydpi-v26/ic_launcher.xml`. `aapt dump xmltree` resolves `android:roundIcon` and `android:icon`; APK ZIP contains adaptive foreground/background/monochrome, both adaptive mipmaps and 10 density PNGs. Built APK SHA-256: `e9527db001cf92c81736117a51fffb580a8f94b842d579933e473e12ad557392`. No device install or running app verification authorized.

**Next owner:** parent dispatches separate design and code/resource reviewers against this exact candidate and hashes. Repair any material findings within owned paths, rerun checks and have reviewers re-check repaired hashes. Release/install remains separate and unauthorized here.
