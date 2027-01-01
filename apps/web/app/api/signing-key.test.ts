import assert from "node:assert/strict";
import { test } from "node:test";
import { signingKey } from "./signing-key";

test("the dedicated key signs; a missing or malformed one is reported without its value", () => {
  const logs: string[] = [];
  const log = (m: string) => { logs.push(m); };
  const key = "n".repeat(43);
  assert.equal(signingKey({ HOLOCENE_INTERNAL_SIGNING_KEY: key, TELEGRAM_HQ_BOT_TOKEN: "old" } as never, log), key);
  assert.deepEqual(logs, []);
  assert.equal(signingKey({} as never, log), undefined);
  assert.equal(signingKey({ HOLOCENE_INTERNAL_SIGNING_KEY: "tiny-value" } as never, log), undefined);
  assert.match(logs[0], /is not set; see docs/);
  assert.match(logs[1], /shorter than 32/);
  assert.doesNotMatch(logs.join(), /tiny-value/);
});
