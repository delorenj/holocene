import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EnrollmentApp } from "./enrollment-app";

test("initial approval surface exposes a labeled numeric code and explicit action", () => {
  const html = renderToStaticMarkup(React.createElement(EnrollmentApp, { clientId: "synthetic-client" }));
  assert.match(html, /Approve an installation/);
  assert.match(html, /for="enrollment-code"/);
  assert.match(html, /inputMode="numeric"/i);
  assert.match(html, /Continue/);
  assert.doesNotMatch(html, /Approval sent/);
});
