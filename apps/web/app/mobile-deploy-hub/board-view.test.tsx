import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Board } from "./board-view";
import { boardFreshness, buildBoard, fromSnapshot, parsePools } from "./board-model";
import { asleep, checked, down, poolAnswer } from "./fixtures";
test("board renders deploy target, old Mac and down state", () => { const model = fromSnapshot({ ...down, status: asleep }); const now = Date.parse(checked); const html = renderToStaticMarkup(<Board board={buildBoard(model.status!, parsePools(poolAnswer), now)} freshness={boardFreshness({ model, stream: "reconnecting", now })} now={now}/>); assert.match(html, /deploy target/); assert.match(html, /Last change 3h ago/); assert.match(html, /Hub API unreachable/); assert.doesNotMatch(html, /Mac down/i); });
