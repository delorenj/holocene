# Pillars: Holocene

Acceptance criteria for decisions in this repo. Global pillars live in `~/.agents/PILLARS.md`;
format and how to cite them: the `pillars` skill. Every pillar here is Jarad's own stated position.
Slugs are stable; cite them by slug.

- **`nothing-parked-only`** (Jarad, 2026-12-07): A core requirement of Holocene Auto is "Nothing
  locked behind a 'parked-only' restriction". For every feature there exists some strategy of speech,
  navigation, steering-wheel buttons, etc. that enables safe operation while driving. The car's UX
  restrictions (NO_TEXT, NO_VIDEO, NO_KEYBOARD, NO_SETUP, `maxItems`, `maxLabel`) still hold: a
  restricted modality is replaced (text by speech, typing by voice, a dialog by a spoken flow, a tap
  by a wheel key), never the feature withheld until the car parks. This covers everything the car
  shows: the native app, the Agent Pad and Wingman pages it hosts, and their settings and diagnostics.
  *Test:* can a driver reach and use this feature with the car moving, using only wheel/rotary keys,
  voice and spoken feedback? An option that answers "park first" fails; between two that pass, pick
  the one that needs fewer glances.
