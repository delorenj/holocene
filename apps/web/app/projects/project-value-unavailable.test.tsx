import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectValueUnavailable } from "./project-value-unavailable";

test("missing owner projections are explicitly unknown, not an empty queue or a writer", () => {
  const html = renderToStaticMarkup(React.createElement(ProjectValueUnavailable));
  assert.match(html, /not an empty queue/);
  assert.match(html, /PX-59/);
  assert.match(html, /CANDYS-97/);
  assert.match(html, /CANDYS-96/);
  assert.match(html, /operator grade, Grolf report, effort, outcome and spend remain unknown/);
  assert.doesNotMatch(html, /<button|<form|\$0/);
});
