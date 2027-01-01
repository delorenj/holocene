# Internal signing key

holocene-web signs two kinds of request to holocene-api: artifact catalog reads
(`apps/web/app/api/artifacts/signed.ts`) and project reviews
(`apps/web/app/api/projects/review-proxy.ts`). The API verifies them in
`apps/api/src/artifacts.ts` and `apps/api/src/reviews.ts`. Signatures are valid for 30 seconds.

Both sides use `HOLOCENE_INTERNAL_SIGNING_KEY`, from
`op://DeLoSecrets/Holocene Internal Signing Key/credential`. It must be at least 32 characters.

| Service | Where it is set | How to apply a change |
|---|---|---|
| API | `.env`, written from `.env.op` by `.mise/scripts/materialize-env.sh` | `systemctl --user restart holocene-api.service` |
| Web | `.env.holocene-web` (untracked) | `docker compose -f ../33god-platform/compose.yaml -p 33god-platform up -d --no-deps --force-recreate holocene-web` |

If the key is missing, too short or an unresolved `op://` reference, signed routes answer 503 and
the service log names the setting. The value is never logged.

## Replacing the key

1. Make the API accept both keys (`signingKeys()` in `apps/api/src/signing-key.ts`), restart it, and check
   that the web app still works.
2. Give the web app the new key and recreate its container. New requests are signed with it.
3. Wait at least 30 seconds after the old container stops, so no old signature is still valid.
4. Remove the old key from both files and from the code that accepts it, then restart both.
5. Check that a request signed with the new key gets 200 and one signed with the old key gets 401.

To roll back before step 4, give the web app the old key again; the API still accepts it. After
step 4, restore the previous commit and the old setting on the API first, then on the web app.
