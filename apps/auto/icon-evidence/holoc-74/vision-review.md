# HOLOC-74 independent vision review (actual pixels)

**Verdict: PASS.** Every gate below passes. The design-acceptance gate that `design-review.md` left BLOCKED is now closed. The two notes at the end do not block and need no repair.

- Candidate commit: `53af1d76630b2060dbc25c32b0a279fcb8af761b` (branch `holoc-74-launcher`; HEAD `3e5a87c` is a docs-only checkpoint).
- Reviewer: a Claude Code session with working image input, independent of the implementer and of the blocked reviewer. Reviewed 2026-11-28.
- Scope: design acceptance of the local candidate only. This review does not attest anything shipped or installed, and it does not authorize publication, a push, a merge or installation.
- Method: I opened each image below and inspected its pixels directly. I computed contrast from the candidate's source palette (`apps/auto/icon-source`) with the WCAG 2.x relative-luminance formula.

## Exact evidence identity (pixels actually viewed)

All files are under `apps/auto/icon-evidence/holoc-74/`. Each one is byte-identical at the candidate commit, at HEAD and in the working tree; its git blob is the same in all three.

| Image | File SHA-256 | Blob |
| --- | --- | --- |
| `pixel-sheet.png` | `42835f0d958718d8e7664f3eaacbbcb2c1a20cc2818ad1df2e5fd3f62d4f14d9` | `d73edf8ea4d0aa6073390b3f6276afe504c00d48` |
| `mark-review.png` | `855d98da1339f97ca5fc0e9034e61cb46ef9a3c0024f383171276eda6f440016` | `7ec1076de6f2b118e1736e573a01b76e145ecc8b` |
| `provider-review.png` | `513cc18030169a5a21dc00dbf8df5a3ce11317cd5423915ea5bae47540aedb52` | `eb6dfcb2f594af009722580d07f763425534edd7` |
| `reference-review.png` | `202ff1e7d1c44621458240ecdb335afaf79fc0358cf1249ce79dc8a53d7c2d9f` | `0dae182f8936c92d4355e34db87ed0b65de4b03d` |
| `parent-reference.png` | `497941ea2b4a94a5b3abe749b608beb4ca6aee608f725ddd48f984805d8b3f9c` | `f8aa12c1244fba40ed2977b0201adde39d88b3e0` |

The four hashes shared with `design-review.md` match it exactly.

## What I saw

- **Candidate mark** (`mark-review.png`): a symmetric, angular burgundy glyph. Two verticals rise from a solid base and join at a heavy crossbar. Above the crossbar the two stems angle inward into prongs with 45° outer chamfers and vertical inner edges. Between the prongs is an open slot at the apex. The glyph reads as an "H" crowned by an open gable, and it sits centred on white with generous padding.
- **Provider original** (`provider-review.png`): a burgundy "A"/house form on cream: a pitched roof, an enclosed gable counter, an H crossbar and two legs.
- **Parent reference** (`parent-reference.png`, `reference-review.png`; the two are visually the same): two stacked circles, each split vertically by a white gap, so they read as facing "3"s / an "8". Three quadrants are near-black and the lower-right quadrant is ochre.
- **Pixel sheet**: for each combination of 32 and 48 px, circle and rounded-square masks, light and dark surround, and color and monochrome, it shows an actual-size thumbnail plus a nearest-neighbour enlargement.

## Gates

| Gate | Result | Evidence |
| --- | --- | --- |
| Recognition at actual 32 px and 48 px (judged on the small thumbnails, not the enlargements) | PASS | In all 16 thumbnails the glyph keeps its silhouette: two legs, a crossbar and a split crown. At 32 px the apex slot is about 2 px wide and stays open in every variant, so the crown never fills into a blob. At 48 px the chamfers read cleanly. |
| Contrast on light and dark surrounds | PASS | Burgundy `#681f34` on cream `#f1f0eb` is **10.0 : 1**. Cream on the charcoal monochrome plate is about **14 : 1**. The color variant brings its own cream plate, so on a black surround the plate edge separates strongly and the glyph is unaffected. |
| Circle and rounded-square masks: clipping and optical margins | PASS | Nothing clips under either mask at either size. The glyph spans about 55–60% of the plate width and sits inside the adaptive-icon safe zone, with even side margins. It sits just low of centre, which optically balances the light, open crown against the heavy base. |
| Monochrome: recognition and separation | PASS | Light monochrome is burgundy on white. Dark monochrome is cream on charcoal. Both read as the same glyph at 32 and 48 px. Android tints the themed-icon layer itself, and the single-shape silhouette survives any tint. |
| Originality against the parent's facing-threes reference | PASS | The two share no geometry: the parent is all circles and a vertical split, while the candidate is all straight edges and chamfers, with no curves and no stacked counters. The palettes also differ (near-black and ochre against burgundy and cream). Nothing was copied. |
| Credible simplification of the `fal-ai/flux/schnell` original | PASS | The candidate keeps the provider's legs, crossbar, burgundy and cream. It replaces the enclosed gable counter with an open apex slot. The enclosed counter would fill in at 32 px, so this change is an improvement for launcher sizes. The simplification is clearly derived from the original and is not a different drawing. |
| Optical polish: balance, spacing, contours, craftsmanship | PASS | The mark is mirror-symmetric with consistent stroke weight. The chamfer angles match. The crossbar is weighted to hold the stems together. The edges are crisp, with no stray nodes or wobble in the large render. |

## Non-blocking notes (no repair required)

1. **32 px on a black surround, color variant:** in the nearest-neighbour enlargement, the antialiased edge of the cream plate shows as a stair-stepped light halo. This is how any light plate rasterizes on black at that size, and it is magnified only by the preview's upscaling. In the actual-size thumbnail it reads as a normal mask edge.
2. **Small shoulder step at 32 px:** where each prong's vertical inner edge meets the crossbar, the step snaps to a 1 px notch, so it looks slightly softer than at 48 px. Recognition is not affected.

## Consequence

AC4's design-acceptance gate is closed for this exact candidate. Any change to the candidate's pixels needs fresh evidence hashes and a fresh review. Publication, the mobile release hub and device installation are still governed only by the ticket, and this review grants none of them.
