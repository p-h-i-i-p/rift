import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compare } from "../src/compare.js";
import { parseSpec } from "../src/analyze.js";
import { witness } from "../src/witness.js";

const requestPath = "/paths/~1orders/post/requestBody/content/application~1json/schema";
const responsePath = "/paths/~1orders/post/responses/200/content/application~1json/schema";
const paramPath = "/paths/~1orders/post/parameters/0/schema";
const change = (code, path) => ({ operation: "POST /orders", severity: "breaking", code, path });
const obj = (properties, required = []) => ({ type: "object", properties, required });
const array = (items) => ({ type: "array", items });
const integer = { type: "integer" };
const str = { type: "string" };
function body(schema, options = {}) {
  const media = options.media ?? "application/json";
  const content = { [media]: { schema } };
  const post = options.response
    ? { responses: { 200: { content } } }
    : { requestBody: { content }, responses: {} };
  return { openapi: options.version ?? "3.1.0", paths: { "/orders": { post } } };
}
function param(schema, name = "count", where = "query") {
  return {
    openapi: "3.1.0",
    paths: { "/orders": { post: { parameters: [{ name, in: where, schema }], responses: {} } } },
  };
}

test("demo has a checked example for each of its five schema breaks", () => {
  const [a, b] = ["before", "after"].map((key) =>
    parseSpec(readFileSync(new URL("../examples/" + key + ".yaml", import.meta.url), "utf8")),
  );
  const before = JSON.stringify([a, b]);
  const examples = Object.fromEntries(
    compare(a, b)
      .map((row) => [row.code, witness(a, b, row)])
      .filter(([, result]) => result),
  );
  assert.deepEqual(examples, {
    "maximum.changed": { direction: "request", value: 101 },
    "required.added": { direction: "request", value: { amount: 1 } },
    "enum.narrowed": { direction: "request", value: { amount: 1, currency: "GBP" } },
    "required.removed": { direction: "response", value: [{ id: "x", status: "pending" }] },
    "enum.widened": {
      direction: "response",
      value: [{ id: "x", status: "refunded", receipt: "x" }],
    },
  });
  assert.equal(JSON.stringify([a, b]), before);
});
test("stable identities only, with case-insensitive header names", () => {
  const c = change("maximum.changed", paramPath + "/maximum");
  const a = param(integer),
    b = param({ ...integer, maximum: 3 });
  assert.equal(witness(a, b, c).value, 4);
  assert.equal(witness(param(integer, "other"), b, c), null);
  assert.equal(witness(param(integer, "count", "header"), b, c), null);
  assert.equal(
    witness(
      param(integer, "X-Count", "header"),
      param({ ...integer, maximum: 3 }, "x-count", "header"),
      c,
    ).value,
    4,
  );
  a.paths["/orders"].post.parameters.push({ name: "count", in: "query", schema: integer });
  assert.equal(witness(a, b, c), null);
});
test("path-level parameters skip operation overrides", () => {
  const c = change("minimum.changed", "/paths/~1orders/parameters/0/schema/minimum");
  const docs = [param(integer), param({ ...integer, minimum: 4 })];
  for (const d of docs) {
    const item = d.paths["/orders"];
    item.parameters = item.post.parameters;
    delete item.post.parameters;
  }
  assert.ok(witness(...docs, c).value < 4);
  docs[0].paths["/orders"].post.parameters = docs[0].paths["/orders"].parameters;
  assert.equal(witness(...docs, c), null);
});
test("validates the entire example and checks the precise rejecting assertion", () => {
  const c = change("enum.narrowed", requestPath + "/properties/id/enum");
  const base = obj({ id: { ...str, enum: ["x", "abc"] }, label: str }, ["label"]);
  const next = obj({ id: { ...str, enum: ["abc"] }, label: str }, ["label"]);
  assert.deepEqual(witness(body(base), body(next), c), {
    direction: "request",
    value: { label: "x", id: "x" },
  });
  // This field no longer has a legal source witness, despite an enum difference.
  base.properties.id.minLength = 2;
  assert.equal(witness(body(base), body(next), c), null);
  delete base.properties.id.minLength;
  next.properties.label = integer;
  assert.equal(witness(body(base), body(next), c), null);
  assert.equal(
    witness(body(base), body(next), { ...c, path: requestPath + "/properties/fake/enum" }),
    null,
  );
});
test("response counterexamples come from the new schema, never the old one", () => {
  const row = change("enum.widened", responsePath + "/items/enum");
  const a = body(array({ ...str, enum: ["a"] }), { response: true });
  const b = body(array({ ...str, enum: ["a", "b"] }), { response: true });
  assert.deepEqual(witness(a, b, row), { direction: "response", value: ["b"] });
  assert.equal(witness(b, a, row), null);
  assert.equal(witness(a, b, { ...row, severity: "info" }), null);
});
test("handles escaped local component names, escaped properties and nested arrays", () => {
  const schema = { $ref: "#/components/schemas/A~1B~0C%20D" };
  const make = (field) => ({
    ...body(array(schema)),
    components: { schemas: { "A/B~C D": obj({ "x/~y": field }) } },
  });
  const row = change("maxLength.changed", requestPath + "/items/properties/x~1~0y/maxLength");
  const a = make(str),
    b = make({ ...str, maxLength: 3 });
  assert.deepEqual(witness(a, b, row), { direction: "request", value: [{ "x/~y": "xxxx" }] });
});
test("cycles, external references, sibling assertions and unsupported keywords fail closed", () => {
  const row = change("maxLength.changed", requestPath + "/maxLength");
  const ref = { $ref: "#/components/schemas/Node" };
  const b = body({ ...str, maxLength: 4 });
  const components = { schemas: { Node: ref } };
  for (const raw of [
    ref,
    { ...ref, minLength: 0 },
    { $ref: "https://example.invalid/schema" },
    { $ref: "#/components/toString" },
    { ...str, pattern: "(.*)+" },
    { ...str, format: "email" },
    { ...str, anyOf: [str] },
    { ...str, readOnly: true },
    { ...str, writeOnly: true },
    { ...str, minLength: 1e10 },
    { ...str, enum: ["x".repeat(200)] },
  ]) {
    assert.equal(witness({ ...body(raw), components }, b, row), null);
  }
});
test("construction, traversal and output budgets reject large examples", () => {
  const row = change("maxItems.changed", requestPath + "/maxItems");
  assert.equal(
    witness(body(array(integer)), body({ ...array(integer), maxItems: 10000000 }), row),
    null,
  );
  assert.equal(
    witness(
      body({ ...array(integer), minItems: 10000000 }),
      body({ ...array(integer), maxItems: 2 }),
      row,
    ),
    null,
  );
  const big = { ...array({ ...str, minLength: 96 }), minItems: 6 };
  assert.equal(witness(body(array(big)), body({ ...array(big), maxItems: 2 }), row), null);
  let a = integer;
  for (let i = 0; i < 5000; i++) a = array(a);
  assert.equal(witness(body(a), body(array(integer)), row), null);
});
test("null values are distinguishable from an absent witness", () => {
  const x = body({ ...str, nullable: true }, { version: "3.0.3" }),
    y = body(str, { version: "3.0.3" });
  assert.deepEqual(witness(x, y, change("nullable.removed", requestPath + "/nullable")), {
    direction: "request",
    value: null,
  });
});
test("non-JSON bodies and unresolvable media keys are skipped", () => {
  const a = body(integer, { media: "text/plain" }),
    b = body({ ...integer, minimum: 1 }, { media: "text/plain" });
  const row = change("minimum.changed", requestPath + "/minimum");
  assert.equal(witness(a, b, row), null);
  assert.equal(
    witness(a, b, { ...row, path: row.path.replace("application~1json", "text~1plain") }),
    null,
  );
});
test("a root object or array can disprove a type compatibility claim", () => {
  const row = change("type.narrowed", requestPath + "/type");
  assert.deepEqual(witness(body(obj({ id: integer }, ["id"])), body(str), row), {
    direction: "request",
    value: { id: 0 },
  });
  assert.deepEqual(witness(body(array(str)), body(str), row), { direction: "request", value: [] });
});
test("custom dialects and ambiguous media declarations do not yield samples", () => {
  const a = body(integer),
    b = body({ ...integer, maximum: 4 });
  const row = change("maximum.changed", requestPath + "/maximum");
  assert.equal(witness({ ...a, jsonSchemaDialect: "urn:example:custom" }, b, row), null);
  a.paths["/orders"].post.requestBody.content["Application/JSON"] = { schema: str };
  assert.equal(witness(a, b, row), null);
});
test("schema keyword names and prototype-sensitive keys stay literal as properties", () => {
  const a = body(obj({ ["__proto__"]: str, nullable: str }, ["__proto__"]));
  const b = body(obj({ ["__proto__"]: str, nullable: str }, ["__proto__", "nullable"]));
  const row = change("required.added", requestPath + "/properties/nullable");
  const sample = witness(a, b, row);
  assert.equal(JSON.stringify(sample.value), '{"__proto__":"x"}');
  assert.equal(Object.getPrototypeOf(sample.value), Object.prototype);
});
