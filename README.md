# Holocene

Holocene is a 33GOD control-plane dashboard that surfaces live fleet, tooling,
and pipeline health from API services, Redis-backed stats, and SSE/polling
feeds. Its UI is built around generic live data components, where specific
panels like Hook Health are just collection renderers over structured backend
payloads.

Holocene Auto and Agent Pad: the simulator iteration loop is in [apps/auto/DEV.md](apps/auto/DEV.md).

Holocene Auto versions ship only through mobile-deploy-hub: `mise run deploy`
(dry run by default), then `mise run deploy --dry-run false`, or `mise run ship`
for the coordinated hub front door. Never bump, tag, publish or install a release
by hand. `mise run auto:hub-apk` exports and verifies a signed release APK only.

Web/API production still deploys on a main push through
`.github/workflows/deploy-web.yml`. For the existing manual service tasks, use
`mise run deploy:web-api`, `mise run deploy:api`, or `mise run deploy:web`;
these do not release Auto. See [HOLOC-82 adoption evidence](evidence/holoc-82/mobile-hub.md)
for verification and remaining hub/target prerequisites.
