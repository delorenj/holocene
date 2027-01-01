import assert from "node:assert/strict";
import { test } from "node:test";
import { domainChoices, domainNames, domainParam, inDomain, kindCounts } from "./domain-model";

const rows = [
  { domain_ids: ["product", "3d-art"], domains: ["Product", "3D Art"], classification: "monolog" as const },
  { domain_ids: ["product"], domains: [], classification: null },
  { domain_ids: [], domains: [], classification: "meeting" as const }
];

test("choices come from the rows with counts, sorted by name", () => {
  assert.deepEqual(domainChoices(rows), [{ id: "3d-art", name: "3D Art", count: 1 }, { id: "product", name: "Product", count: 2 }]);
});

test("a selected domain with no recordings stays listed at zero", () => {
  assert.deepEqual(domainChoices([rows[2]], "midi"), [{ id: "midi", name: "midi", count: 0 }]);
});

test("the filter matches any of a recording's domains; empty means all", () => {
  assert.equal(inDomain(rows, "3d-art").length, 1);
  assert.equal(inDomain(rows, "product").length, 2);
  assert.equal(inDomain(rows, "midi").length, 0);
  assert.equal(inDomain(rows, "").length, 3);
});

test("a domain without a name shows its id", () => {
  assert.deepEqual(domainNames(rows[1]), ["product"]);
});

test("the URL value is only ever an id", () => {
  assert.equal(domainParam("3d-art"), "3d-art");
  for (const bad of [null, "", "--view", "a b", "x".repeat(65)]) assert.equal(domainParam(bad), "");
});

test("kind counts follow the filtered rows", () => {
  assert.deepEqual(kindCounts(inDomain(rows, "product")), { monolog: 1, unsorted: 1 });
});
