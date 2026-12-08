# Supervisor checks

These are source-worktree checks, not served-pad, installed-native or moving-Honda proof.

## Workspace typechecks

Executed from `/home/delorenj/code/33GOD/holocene/.worktrees/holoc-94-driving-paths`:

1. `heavy pnpm install --frozen-lockfile --offline` — exit 0; 393 packages reused, no downloads, lockfile unchanged. Existing `.npmrc` warned that `${NPM_TOKEN?}` was unset; no token printed. Dependency scripts esbuild/sharp ignored by existing workspace policy.
2. `heavy pnpm --filter @holocene/bloodbank-client build` — exit 0.
3. `heavy pnpm --filter @holocene/org-model build` — exit 0.
4. `heavy pnpm --filter @holocene/api typecheck` — exit 0 (`tsc --noEmit`).
5. `heavy pnpm --filter @holocene/web typecheck` — exit 0 (`tsc --noEmit`).

Full raw output stays in profile scratch as `holoc94-workspace-install.log`, `holoc94-bb-build.log`, `holoc94-org-build.log`, `holoc94-api-typecheck.log` and `holoc94-web-typecheck.log`. No API/web application source changed in this scope. Generated dependency/build/cache outputs are not source deliverables and will not be staged.

## Supervised carrier

Default Codex provider encountered expired OpenAI refresh warnings; an explicit new per-invocation AutomaticAI provider using an env-key from the existing vault reference successfully began execution. No global CLI auth/config or other repository was edited. Recoverable session: `01a252f9-0e8f-7c81-a31f-1c659c2e4a29`; implementation log/result are profile scratch `holoc94-codex.log` / `holoc94-codex-result.txt` (raw log not a source artifact). Earlier carriers exited before source changes; only one carrier is active for this slice.
