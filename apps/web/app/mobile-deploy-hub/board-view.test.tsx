import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Board, BoardPlaceholder } from "./board-view";
import {
  boardFreshness,
  buildBoard,
  fromSnapshot,
  parsePools,
} from "./board-model";
import { asleep, checked, down, live, poolAnswer, snapshot, unreachable } from "./fixtures";
test("board renders deploy target, old Mac and down state", () => {
  const model = fromSnapshot({ ...down, status: asleep });
  const now = Date.parse(checked);
  const html = renderToStaticMarkup(
    <Board
      board={buildBoard(model.status!, parsePools(poolAnswer), now)}
      freshness={boardFreshness({ model, stream: "reconnecting", now })}
      now={now}
    />,
  );
  assert.match(html, /deploy target/);
  assert.match(html, /Last change 3h ago/);
  assert.match(html, /Hub API unreachable/);
  const mac = html.split("<h2>mac</h2>")[1];
  assert.doesNotMatch(mac, /down|unreachable/i);
});

test("No data placeholder displays problem code and detail", () => {
  const html = renderToStaticMarkup(
    <BoardPlaceholder
      load={{ status: "error", error: "MDH_HUB_DOWN: connect ECONNREFUSED" }}
    />,
  );
  assert.match(html, /MDH_HUB_DOWN/);
  assert.match(html, /connect ECONNREFUSED/);
});

test("Hub down, Mac unreachable and relative times render faithfully", () => {
  const now = Date.parse(checked);
  const model = fromSnapshot({ ...down, status: unreachable });
  const render = (status: unknown) =>
    renderToStaticMarkup(
      <Board
        board={buildBoard(
          fromSnapshot({ ...down, status }).status!,
          parsePools(poolAnswer),
          now,
        )}
        freshness={boardFreshness({ model, stream: "live", now })}
        now={now}
      />,
    );
  const html = render(unreachable);
  assert.match(html, /Hub API unreachable/);
  assert.match(html, /2026-12-10T12:00:00Z/);
  assert.match(html, /Unreachable: timeout/);
  assert.match(html, /no view yet/);
  assert.match(html, /since <time dateTime="2026-12-10T11:48:00Z">12m<\/time>/);
  assert.match(
    html,
    /expected end <time dateTime="2026-12-10T12:05:00Z">in 5m<\/time>/,
  );
  const withView = {
    ...unreachable,
    stale: { mac: { ...unreachable.stale.mac, since: "2026-12-10T09:00:00Z" } },
  };
  assert.match(render(withView), /last change 3h ago/);
});

test("Live board renders claimants with their run, places, stale tickets, expiry and reading age", () => {
  const now = Date.parse(checked);
  const linux = live.hosts.linux;
  const status = {
    ...live,
    hosts: {
      ...live.hosts,
      linux: {
        ...linux,
        phones: [
          {
            resource: "s26",
            reachability: { state: "reachable", checked_at: "2026-12-10T11:57:00Z" },
          },
        ],
        locks: [{ ...linux.locks[0], expires_at: "2026-12-10T11:59:00Z" }],
        waiters: [
          { ...linux.waiters[0], holder: null, repo: "tower", run: "42", stale: true },
          { pool: "gone", kind: "job", holder: "orphan request", positions: { adb: 2 } },
        ],
      },
    },
  };
  const model = fromSnapshot({ ...snapshot, status });
  const html = renderToStaticMarkup(
    <Board
      board={buildBoard(model.status!, parsePools(poolAnswer), now)}
      freshness={boardFreshness({ model, stream: "live", now })}
      now={now}
    />,
  );
  assert.match(html, /Reachability: reachable · checked <time[^>]*>3m<\/time> ago/);
  assert.match(html, /lease · agent · test/);
  assert.match(html, /expires <time[^>]*>1m ago<\/time> · expired/);
  assert.match(html, /app run 1 · place 1/);
  assert.match(html, /Position 1 · tower run 42 \(deploy\)/);
  assert.match(html, /ETA 1s–2s · stale ticket/);
  assert.match(html, /gone[\s\S]*orphan request/);
});

test("each Hold on a pooled Resource names the slot lock it holds", () => {
  const now = Date.parse(checked);
  const slot = (lock: string, holder: string) => ({ resource: "emu", lock, kind: "lease", holder });
  const status = {
    ...live,
    hosts: { ...live.hosts, linux: { ...live.hosts.linux, locks: [slot("emu-1", "alice"), slot("emu-2", "bob")] } },
  };
  const model = fromSnapshot({ ...snapshot, status });
  const html = renderToStaticMarkup(
    <Board
      board={buildBoard(model.status!, parsePools(poolAnswer), now)}
      freshness={boardFreshness({ model, stream: "live", now })}
      now={now}
    />,
  );
  assert.match(html, /lease on emu-1 · alice/);
  assert.match(html, /lease on emu-2 · bob/);
  // A Hold on the Resource's own lock reads as before.
  assert.doesNotMatch(html, /on adb/);
});
