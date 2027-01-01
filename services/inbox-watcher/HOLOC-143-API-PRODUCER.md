# HOLOC-143: the Summary button's governed publisher

Pressing Summary on any Wingman tile can now publish one governed audio
generation, through the authority described in `HOLOC-141-CHECKPOINT.md`.
**It is off.** No journal, route, enrollment, credential or setting was created.
With no settings the API spawns nothing and answers as before: full text, rendered audio,
`audio_status: "rendered_admission_unavailable"`, no `generation`.

## Path

`apps/api/src/wingman.ts` runs `summary_bridge.py` once per step. The request is
JSON on stdin and the result is one JSON line on stdout. The bearer, text and
audio never enter argv, the environment, stderr or a log.

1. The API numbers the press when the request arrives, looks up the pane, then reads the
   transcript once. That read is the snapshot. It happens a few seconds after the press,
   so lines written during the lookup are included and nothing later is. `capture`
   records it: the pane, pid, process start and agent session from `pj crank panes --json`,
   plus the size and SHA-256 of the bytes read. It needs the caller's enrolled device,
   because it replaces the pane's earlier Summary. It runs beside the text. Any wait left
   over comes out of the audio budget, so the text is never held longer than for a render.
2. Text and synthesis, unchanged. After the render, just before the upload, the API reads
   `pj crank panes` again and refuses if the pane no longer holds that process and
   session. An agent replaced during the upload itself is not detected; the clip still
   says what was true when the transcript was read.
3. `publish`: refuses unless step 1 is still the pane's newest press, resolves the
   device, prepares the attempt, uploads through `Coordinator.publish`, then reads the
   seven-field `generation` in one transaction (`Authority.summary_grant`).
4. `cancel`: withdraws the exact attempt when its result came too late, could not be
   read, reported a failed withdrawal, was replaced by a newer press, or the car
   disconnected before the response. The API names the attempt before `publish`, so it
   never depends on the answer. It tries three times over about four seconds of waiting.
   If all three fail, or the API stops first, the clip ends at its deadline.

The agent writing more after step 1 changes nothing. Presses on one pane take effect in
the order their requests arrived: captures run one at a time, and a press that a newer one
has replaced is not recorded and does not publish. That order is kept in the API process,
which must be the only one serving Summary. A second press that gets as far as step 1
replaces the first, even if it then ends without audio. A per-pane lock makes a press or
a cancel wait for an upload already under way.

The bridge takes no route, enrollment, revision or lifetime from the caller.

On the API's timeout the bridge gets SIGTERM. `capture` and `cancel` stop at once;
`publish` finishes the bounded upload, then withdraws, because dying mid-upload leaves bytes nobody can account for,
which fences **every** clip on that route (`UnresolvedPublication`). SIGKILL, a
service stop that also kills a running `mc`, or a failed upload still leaves that
fence. The bridge releases it after its own failed upload, on a cancel and on the next
press from any pane, by withdrawing the lost generation (see "Releasing a fence" in
HOLOC-109-removal-worker.md).

## `audio_status`

| Value | Meaning |
| --- | --- |
| `published` | `generation` is present and was active when returned |
| `rendered_admission_unavailable` | not configured |
| `admission_context` | the agent was replaced or could not be identified, a newer press took over, the press could not be recorded or its answer could not be read, or `pj` reports no `processStart` |
| `admission_device` | registry missing, bearer unknown or revoked, or no current enrollment on the route |
| `admission_configuration` | a setting is missing or invalid |
| `admission_publication` | the authority or upload refused (a v3 journal reports `admission_context`) |
| `admission_request` | malformed bridge request |
| `admission_timeout`, `audio_timeout` | out of time; nothing is left active |

Every one keeps the text. A context refusal skips synthesis, so text returns sooner.

## Provisioning, not performed

These steps change credentials, permissions or live state and need operator authorization.
Review privacy, retention, access and disk growth first: the journal stores full Summary
text and source identifiers, and nothing trims it.

**Clip files outlive the clip.** Ending a Summary stops playback; it does not delete
`summary/<random>.ogg` from the bucket. Only the inbox watcher runs the removal worker, and
only when it is configured with this journal, which step 4 rules out. The bucket serves
objects without sign-in to anyone who has the exact random name, as it does for replies.
A bucket lifecycle rule deletes `summary/` files after one day (operator approved, set
2026-12-31): `mc ilm rule add --prefix "summary/" --expire-days 1 delo/holocene-auto`.
Deletion is by age, in the bucket's own daily pass, so a file can outlast 24 hours. The
journal never reads an ended clip's file, so ending and acknowledging a clip work the same
once it is gone. A route on another bucket needs its own rule.

1. Enroll the native install in the device registry through the existing enrollment flow.
   The enrollment ID, installation ID and registry device ID are the same value.
2. Run `withdrawal_setup.py --db ABSOLUTE_DB --route ROUTE --registry ABSOLUTE_REGISTRY enroll DEVICE`
   for a dry run, then repeat with `--apply` after authorization. Run it once for each newly
   enrolled install. It creates a missing schema 4 journal, route and enrollment. It refuses
   incompatible existing state; it does not migrate schema 3. Use `status` with the same
   global arguments to inspect the route.
3. Configure and link `deploy/systemd/holocene-withdrawal.service`. Route HTTPS to it at the
   one address the app has built in: host `agent-pad.delo.sh`, exact paths `/v1/withdrawal`
   (GET and POST; receipts) and `/v2/withdrawal` (GET; the playback check). Both are needed.
   In the homelab that is a Traefik router beside `agent-pad-digest.yml`, with
   `http://host.docker.internal:8771` as the service. Link `deploy/systemd/holocene-api.service.d/70-summary-audio.conf`
   to the API and configure its journal, route, bucket and registry for the same scope.
   The API's `HOLOC_SUMMARY_LIFETIME_SECONDS` has no default; use 600 unless the operator
   chooses otherwise. Values below 300 are refused.
4. The inbox watcher does **not** need these settings for Summary. Giving the watcher the
   authority settings changes how car replies are published; do not add them for Summary alone.

## Serving and native app

`withdrawal_serve.py` composes the per-device adapter and HTTP server. The source unit and
API drop-in remain inactive until linked and configured. Native enrollment now provisions a
scope journal and installs the V2 controller from the enrolled credential. This source change
still needs a mobile release. No live provisioning, service activation or device playback is
claimed here.

## Checks

```sh
(cd services/inbox-watcher && python3 -B -m unittest test_summary_bridge test_wingman_summary)
(cd apps/api && node --import tsx --test src/wingman.test.ts)
```

They use disposable journals and a private directory as the bucket, and replace only
the `mc` process and the vault read (`summary_bridge_fixture.py`). They do not prove
live `pj` facts, live synthesis or playback on a phone.
