# HOLOC-143: the Summary button's governed publisher

Pressing Summary on any Wingman tile can now publish one governed audio
generation, through the authority described in `HOLOC-141-CHECKPOINT.md`.
**It is off.** No journal, route, enrollment, credential or setting was created,
and no context owner exists yet (HOLOC-149). With no settings the API spawns
nothing and answers as before: full text, rendered audio,
`audio_status: "rendered_admission_unavailable"`, no `generation`.

## Path

`apps/api/src/wingman.ts` runs `summary_bridge.py` once per step. The request is
JSON on stdin and the result is one JSON line on stdout. The bearer, text and
audio never enter argv, the environment, stderr or a log.

1. `capture`, **before** the transcript is read: returns the revision the context
   owner committed, only if its pane, pid, process start and agent session equal
   what `pj crank panes --json` reports now.
2. Text and synthesis, unchanged.
3. `publish`: refuses if the owner advanced since step 1, resolves the device,
   prepares the attempt, uploads through `Coordinator.publish`, then reads the
   seven-field `generation` in one transaction (`Authority.summary_grant`).
4. `cancel`: withdraws the exact attempt when its result came too late, could not be
   read, reported a failed withdrawal, or the car disconnected before the response. The API names the attempt before `publish`, so it never depends on the answer.

The bridge only reads a context. It never creates or advances one, and takes no
route, enrollment, revision or lifetime from the caller.

On the API's timeout the bridge gets SIGTERM. `capture` and `cancel` stop at once;
`publish` finishes the bounded upload,
then withdraws, because dying mid-upload leaves bytes nobody can account for,
which fences **every** clip on that route (`UnresolvedPublication`). SIGKILL, a
service stop that also kills a running `mc`, or a failed upload still leaves that
fence; recovery is the existing reconciliation, not this bridge.

## `audio_status`

| Value | Meaning |
| --- | --- |
| `published` | `generation` is present and was active when returned |
| `rendered_admission_unavailable` | not configured |
| `admission_context` | no owner context, or it does not match this pane, process, session or revision; also a `pj` without `processStart` |
| `admission_device` | registry missing, bearer unknown or revoked, or no current enrollment on the route |
| `admission_configuration` | a setting is missing or invalid |
| `admission_publication` | the authority or upload refused (a v3 journal reports `admission_context`) |
| `admission_request` | malformed bridge request |
| `admission_timeout`, `audio_timeout` | out of time; nothing is left active |

Every one keeps the text. A context refusal skips synthesis, so text returns sooner.

## What the context owner must supply (HOLOC-149, open)

`Authority.summary_set_context(route, summary_scope(session, pane), revision, binding)`,
committed before a changed value counts as current, with `binding` as non-empty strings:

- `pane_session`, `pane_id`: the zellij session and numeric pane id
- `pid`, `process_start`: as reported by `pj crank panes --json` (`processStart`)
- `agent_session`: the agent's native session id
- `source_revision`: the owner's own revision of the transcript source

`wingman_summary.summary_scope` is the shared scope name. It leaves out process and
session so a new process in the same pane advances that scope. Polling is not an owner.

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
   how long a published summary stays playable. It has no default.

Setting any of these on the API before the context owner exists only turns
`rendered_admission_unavailable` into an `admission_*` refusal.

## Checks

```sh
(cd services/inbox-watcher && python3 -B -m unittest test_summary_bridge test_wingman_summary)
(cd apps/api && node --import tsx --test src/wingman.test.ts)
```

They use disposable journals and a private directory as the bucket, and replace only
the `mc` process and the vault read (`summary_bridge_fixture.py`). The test plays the
context owner. They do not prove a live owner, live synthesis or playback on a phone.
