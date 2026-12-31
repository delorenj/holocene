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

1. The API reads the transcript once. `capture` records that press as a snapshot: the
   pane, pid, process start and agent session from `pj crank panes --json`, plus the size
   and SHA-256 of the bytes just read. It needs the caller's enrolled device, because
   it replaces the pane's earlier Summary. It runs beside the text and never delays it.
2. Text and synthesis, unchanged. Beside the render, the API reads `pj crank panes`
   again and refuses if the pane no longer holds that process and session.
3. `publish`: refuses unless step 1 is still the pane's newest press, resolves the
   device, prepares the attempt, uploads through `Coordinator.publish`, then reads the
   seven-field `generation` in one transaction (`Authority.summary_grant`).
4. `cancel`: withdraws the exact attempt when its result came too late, could not be
   read, reported a failed withdrawal, or the car disconnected before the response. The API names the attempt before `publish`, so it never depends on the answer.

The agent writing more after step 1 changes nothing: the clip says what was true at the
press. A second press on the same pane replaces the first, even if the second one ends
without audio. A per-pane lock makes a press wait for an upload already under way.

The bridge takes no route, enrollment, revision or lifetime from the caller.

On the API's timeout the bridge gets SIGTERM. `capture` and `cancel` stop at once;
`publish` finishes the bounded upload, then withdraws, because dying mid-upload leaves bytes nobody can account for,
which fences **every** clip on that route (`UnresolvedPublication`). SIGKILL, a
service stop that also kills a running `mc`, or a failed upload still leaves that
fence; recovery is the existing reconciliation, not this bridge.

## `audio_status`

| Value | Meaning |
| --- | --- |
| `published` | `generation` is present and was active when returned |
| `rendered_admission_unavailable` | not configured |
| `admission_context` | the agent was replaced or could not be identified, a newer press took over, the press could not be recorded, or `pj` reports no `processStart` |
| `admission_device` | registry missing, bearer unknown or revoked, or no current enrollment on the route |
| `admission_configuration` | a setting is missing or invalid |
| `admission_publication` | the authority or upload refused (a v3 journal reports `admission_context`) |
| `admission_request` | malformed bridge request |
| `admission_timeout`, `audio_timeout` | out of time; nothing is left active |

Every one keeps the text. A context refusal skips synthesis, so text returns sooner.

## Provisioning, not performed

Each step changes credentials, permissions or live state and needs the operator's
authorization. Review privacy, retention, access and disk growth first: the journal
stores full summary text and source identifiers.

1. Create a journal with `Authority.initialize(path)` (schema 4). If one already
   exists at schema 3, `Authority.migrate_v3_to_v4(path)` needs its own authorization
   and migration plan.
2. `add_route(route, 'car')`, and create the lock and scratch directories.
3. Enroll the car: a `device_registry.put_device` entry holding an `op://` reference,
   then `add_enrollment(route, epoch, installation, credential=credential_identity(reference))`.
   The bridge matches on that immutable credential identity, so a replacement
   credential under the same installation works.
4. Serve the withdrawal adapter (`withdrawal_http.py`) to that device for the same
   route, enrollment and journal.
5. Give `holocene-api.service` and the watcher the **same** journal, lock directory
   and route map: `HOLOC_WATCHER_AUTHORITY_DB`, `HOLOC_WATCHER_LOCK_DIR`,
   `HOLOC_WATCHER_SCRATCH_DIR`, `HOLOC_WATCHER_CAR_ROUTE`,
   `HOLOC_WATCHER_ROUTE_BUCKETS`, `HOLOC_WATCHER_MC_ALIAS`, `HOLOC_WATCHER_MC_ENDPOINT`.
   The API also needs `HOLOCENE_DEVICE_REGISTRY` and `HOLOC_SUMMARY_LIFETIME_SECONDS`,
   how long a published summary stays playable. It has no default. Use 600 unless the
   operator chooses otherwise. It must outlast a slow upload, or expiry fences the route.

## Checks

```sh
(cd services/inbox-watcher && python3 -B -m unittest test_summary_bridge test_wingman_summary)
(cd apps/api && node --import tsx --test src/wingman.test.ts)
```

They use disposable journals and a private directory as the bucket, and replace only
the `mc` process and the vault read (`summary_bridge_fixture.py`). They do not prove
live `pj` facts, live synthesis or playback on a phone.
