import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSpec, analyze, maxBytes } from "../src/analyze.js";
const sample = (n) =>
  readFileSync(new URL("../examples/" + n + ".yaml", import.meta.url), "utf8");
const a = sample("before"),
  b = sample("after");
test("document metadata and directional sample contract", () => {
  let r = analyze(a, b);
  assert.deepEqual(r.summary, { breaking: 6, review: 2, info: 2 });
  assert.equal(r.before.version, "1.4.0");
  assert.equal(r.after.version, "2.0.0");
  assert.deepEqual(analyze(a, JSON.stringify(parseSpec(a))).changes, []);
  assert.ok(
    analyze(b, a).changes.some(
      (c) => c.operation === "GET /balances" && c.severity === "breaking",
    ),
  );
});
test("parser identifies side, rejects duplicate keys, aliases and ambiguous metadata", () => {
  assert.throws(() => analyze(a, "paths: {}\npaths: {}"), /Candidate: Line 2/);
  assert.throws(() => parseSpec("a: &a 3\nb: *a"), /aliases/);
  assert.throws(() => analyze("broken", b), /Baseline/);
  assert.throws(() => parseSpec(a.replace("1.4.0", "1.4")), /version/);
  assert.throws(() => parseSpec("x".repeat(maxBytes + 1)), /4 MiB/);
  assert.throws(() => parseSpec(a.replace("3.0.3", "3.2.0")), /OpenAPI/);
});
test("unsafe numeric casts rejected and object keys retained", () => {
  assert.throws(
    () => parseSpec(a + "\nx-big: 9007199254740993"),
    /safe integer/,
  );
  const doc = parseSpec(
    a + "\nx-data: { __proto__: example, constructor: other }",
  );
  assert.equal(Object.hasOwn(doc["x-data"], "__proto__"), true);
  assert.equal(doc["x-data"].constructor, "other");
});
