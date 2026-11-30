# HOLOC-85: retire the out-of-hub web version-mutation surface

Candidate only, **not landed**. The parent (Holocene PM) commissions the
independent check and owns landing plus MOBI-54 coordination. No push, merge,
deploy, release, version change, install or board write was made here.

## Scope (belsky-doctrine: one level up)

The ask was four scanner matches. One level up is **the whole web
version-mutation interface and every route into it**: tasks, the alias, the
inherited parent tasks with the same names, and the script's mutation code.
Nothing new was built.

| Path | Change |
| --- | --- |
| `mise.toml` | Removed the `mise-versioning` managed block, its mutation tasks `version:bump` (with alias `version:bump-patch`), `version:bump-minor`, `version:bump-major` and `version:sync`, and the "re-run init" marker. Kept read-only `version` and `version:check` with their original `run` lines. Added five refusing tombstones (see below). `deploy`, `ship`, `deploy:web-api`, `deploy:api` and `deploy:web` are byte-unchanged. |
| `.mise/scripts/versioning.sh` | Read-only: `current`, `check` and `files` only. All write paths are deleted: `write_version`, `write_all`, `bump_semver`, `cmd_bump`, `cmd_set`, `cmd_sync` and gittag tag creation. Any other command exits 1 and points to mobile-deploy-hub. A `gittag` manifest entry is refused. |
| `.mise/version-files.conf` | Comments only. It still holds `json package.json`, with no gittag entry. |
| `apps/auto/tools/tests/test_hub_adoption.py` | Adapted the HOLOC-82 tests to the read-only engine. Added `VersionSurfaceRetirementTests` (4 tests). |
| `evidence/holoc-85/*` | This record, plus the two read-only hub runner scripts used below. |

Unchanged: `.github/workflows/deploy.yml` (hub caller), `deploy-web.yml`,
`tools/ci/mobile-deploy.json`, `apps/auto/tools/hub-version.mjs`, the Auto
Gradle version authority and the web `package.json` version (`0.0.1`).

### Why tombstones, not plain deletion

The parent `~/code/33GOD/mise.toml` (not edited; out of scope) defines
`version:bump` (with alias `version:bump-patch`), `-minor`, `-major` and
`version:sync` against the parent's own `versioning.sh` and `gittag .`. mise
inherits these into Holocene, so deleting the tasks alone would leave all five
names reachable from this repo, where they would bump and tag the parent.

- Native `disable = true` is **not supported** by the installed mise
  `2026.9.12`. In a scratch fixture it failed with
  `unknown field 'disable', expected one of ...`, which is a parse error for the
  whole config.
- Each retired name therefore refuses explicitly with
  `echo '<message>' >&2; exit 2`. The tombstone runs nothing else, is never a
  wrapper to a mutation, and its text names no task or script command, so the
  hub's task-text scan stays honest without being relaxed.
- In a scratch fixture where the parent tasks and the alias would `touch` a
  sentinel, every child tombstone exited 2 and the sentinel was never created.
  `VersionSurfaceRetirementTests.test_tombstones_shadow_inherited_parent_mutations_in_a_mise_fixture`
  turns that into a regression.

### Regeneration routes

- pjangler parity (`mise.versioning` rule, `src/parity/rules.ts`, installed
  `pj` 1.5.97) already **skips** any repo carrying `tools/ci/mobile-deploy.json`
  (PJAN-210): "the hub is the version authority, so pjangler authors no version
  tasks, versioning script or version-files manifest here". Holocene carries that
  file, so `pj migrate` will not re-add the block. Not re-verified beyond reading
  the source.
- The mise-versioning skill's `init.sh` would re-add the block if someone ran it
  by hand. The `mise.toml` comment and the script header say not to. The managed
  marker is gone, and the regression test fails if it returns.
- Shared tooling (the skill, the pjangler template and the parent 33GOD
  `mise.toml`) was deliberately not touched.

## Checks actually executed (2026-11-30)

Hub: `/home/delorenj/code/mobile-deploy-hub/.worktrees/mobi-54-activation-20261130`
at **`babc8d8b43015481057f8ae9e3b9419f913ede03`**. It was clean and read only.
Its policy is `HUB_POLICY sha256=b11a907e`, and it lists `delorenj/holocene` as
`holocene-auto`, android, `tag_prefix auto-v`.

Logs are kept locally in `runtime/verification/holoc85/` (ignored; they hold no
credentials).

| Command | Result |
| --- | --- |
| `node evidence/holoc-85/hub-checkapp.mjs <hub> <this worktree>`: the hub's own `checkTasks`, `checkShipTask`, `checkApp` and gate `checkConformance` against this tree | exit **0**. `CHECK_TASKS OK []`, `CHECK_SHIP OK []`, `CHECK_APP_OK delorenj/holocene`, `GATE_CHECK_CONFORMANCE_OK delorenj/holocene` |
| Same runner against base `ee815f5`, extracted with `git archive` to scratch | exit **1**. It reports exactly 4 `CHECK_APP_FAIL`s (`version:bump`, `-minor`, `-major`, `version:sync`: "would bump outside the hub") and `HUB_GATE_REFUSED conformance: 4 ways around the hub`. This is the before-state |
| Hub `node tools/conformance.mjs`, all policy apps, each app's **remote main** | exit **1**. Six apps are OK; Holocene remote `main` still shows the 4 failures, because this candidate is not landed |
| `node evidence/holoc-85/hub-conformance-all-local-holocene.mjs <hub> <worktree>`: the hub's `conformance()` over all policy apps, with Holocene read from this worktree and the other apps from remote main | exit **0**. All 7 `CONFORMANCE_OK`, then `ALL_POLICY_APPS_CONFORMANCE_OK` |
| `TMPDIR=<scratch> heavy mise run auto:hub-check` | exit **0**. **24/24** OK: 20 existing tests (2 adapted) plus 4 new HOLOC-85 tests |
| Mutation check: the new tests run against the old `mise.toml` and, separately, the old `versioning.sh` (scratch copies) | Both **fail**: the old mise.toml has 9 failures and 2 errors; the old script has 1 failure in the retirement class and 3 in the web-tag test. The tests detect a regression |
| `pnpm install --frozen-lockfile --ignore-scripts` (worktree-isolated) | exit 0; lockfile unchanged |
| `pnpm --filter './packages/*' build` | exit 0 (needed for type declarations; output is ignored) |
| `pnpm --filter @holocene/api typecheck` | exit **0** |
| `pnpm --filter @holocene/web typecheck` | exit **0** |
| `mise run version`, `mise run version:check` in this worktree | `v0.0.1`; `all files in parity at v0.0.1` |
| `mise run version:bump`, `version:bump-patch`, `version:bump-minor`, `version:bump-major`, `version:sync` in this worktree | each exits **2** with the refusal; no files or tags change |
| `git diff --check` | exit 0 |

No real-source mutation was run: every bump and sync attempt happened in a
scratch fixture, or was a tombstone or refused command that exits before
writing anything.

## Limitations and what is still owed

- Not landed. Live hub conformance (remote `main`) stays red until the parent
  lands this candidate. The hub gate also reads the checkout, so MOBI-54's
  enrolment dry run depends on the landing.
- The parent 33GOD `version:*` tasks still exist for the 33GOD repo itself.
  Holocene only shadows them. Retiring them there is outside HOLOC-85.
- No hub release, dry deploy, install or MOBI-54 board change was made.
- The required independent check has not been run; the parent commissions it.
