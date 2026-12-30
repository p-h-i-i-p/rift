import test from "node:test";
import assert from "node:assert/strict";
import { compareSchema } from "../src/schema.js";

function diff(a, b, direction = "request", beforeDoc, afterDoc) {
  const rows = [];
  compareSchema(a, b, {
    direction,
    path: "/s",
    beforeDoc,
    afterDoc,
    emit: (severity, code, path, message) => rows.push({ severity, code, path, message }),
  });
  return rows;
}
function breaks(a, b, dir = "request", ...docs) {
  return diff(a, b, dir, ...docs)
    .filter((x) => x.severity === "breaking")
    .map((x) => x.code);
}
const obj = (properties, required = [], extra = {}) => ({
  type: "object",
  properties,
  required,
  ...extra,
});
const str = { type: "string" };
const arr = (items) => ({ type: "array", items });
const ref = { $ref: "#/components/schemas/Node" };
const doc = (node) => ({ openapi: "3.1.0", components: { schemas: { Node: node } } });
test("enum changes respect the direction of the data flow", () => {
  const a = { ...str, enum: ["red", "green"] },
    b = { ...str, enum: ["green", "blue"] };
  assert.deepEqual(breaks(a, b), ["enum.narrowed"]);
  assert.deepEqual(breaks(a, b, "response"), ["enum.widened"]);
  assert.deepEqual(breaks(a, str), []);
  assert.deepEqual(breaks(a, str, "response"), ["enum.widened"]);
  assert.deepEqual(breaks(str, a), ["enum.narrowed"]);
  assert.deepEqual(diff(a, { ...a, enum: ["green", "red", "red"] }), []);
});
test("const, deep enum equality and null members", () => {
  assert.deepEqual(diff({ const: { a: 1, b: 2 } }, { enum: [{ b: 2, a: 1 }] }), []);
  assert.deepEqual(breaks({ const: false }, { const: true }), ["enum.narrowed"]);
  assert.deepEqual(breaks({ enum: [null, "a"] }, { enum: ["a"] }), ["enum.narrowed"]);
});
test("integer is a subset of number", () => {
  const a = { type: "integer" },
    b = { type: "number" };
  assert.deepEqual(breaks(a, b), []);
  assert.deepEqual(breaks(a, b, "response"), ["type.widened"]);
  assert.deepEqual(breaks(b, a), ["type.narrowed"]);
  assert.deepEqual(diff(b, { type: ["number", "integer"] }), []);
});
test("3.0 nullable migrates to 3.1 type unions, not an independent nullable flag", () => {
  const a = { ...str, nullable: true },
    b = { type: ["null", "string"] };
  assert.deepEqual(diff(a, b, "request", { openapi: "3.0.3" }, doc()), []);
  assert.deepEqual(diff(a, str, "request", doc(), doc()), []);
  assert.deepEqual(breaks(a, str), ["nullable.removed"]);
  assert.deepEqual(breaks(str, b, "response"), ["nullable.added"]);
});
test("array element changes carry an escaped pointer", () => {
  const old = obj({ "a/~b": arr(str) });
  const next = obj({ "a/~b": arr({ ...str, minLength: 1 }) });
  assert.equal(diff(old, next)[0].path, "/s/properties/a~1~0b/items/minLength");
  assert.deepEqual(breaks(old, next, "response"), []);
});
test("array, string, object and numeric cardinality", () => {
  for (const [k, a, b] of [
    ["minLength", 1, 2],
    ["maxLength", 7, 4],
    ["minItems", 1, 2],
    ["maxItems", 10, 1],
    ["minProperties", 1, 3],
    ["maxProperties", 10, 1],
    ["minimum", -10, 0],
    ["maximum", 100, 99],
    ["uniqueItems", false, true],
    ["multipleOf", 2, 6],
  ]) {
    const old = { [k]: a },
      next = { [k]: b };
    assert.deepEqual(breaks(old, next), [k + ".changed"]);
    assert.deepEqual(breaks(next, old, "response"), [k + ".changed"]);
    assert.deepEqual(breaks(next, old), []);
  }
});
test("boolean and numeric exclusive bounds agree", () => {
  assert.deepEqual(diff({ minimum: 2, exclusiveMinimum: true }, { exclusiveMinimum: 2 }), []);
  assert.deepEqual(breaks({ maximum: 7 }, { exclusiveMaximum: 7 }), ["exclusiveMaximum.changed"]);
  assert.deepEqual(diff({ maximum: 7 }, { maximum: 7, exclusiveMaximum: 8 }), []);
});
test("required projected through readOnly and writeOnly", () => {
  const old = obj({ id: { ...str, readOnly: true }, password: { ...str, writeOnly: true } });
  const next = { ...old, required: ["password", "id"] };
  assert.deepEqual(
    diff(old, next).map((x) => x.path),
    ["/s/properties/password"],
  );
  assert.deepEqual(
    diff(next, old, "response").map((x) => x.path),
    ["/s/properties/id"],
  );
  assert.deepEqual(breaks(next, old), []);
  assert.deepEqual(breaks(next, old, "response"), ["required.removed"]);
  assert.deepEqual(breaks(obj({ id: str }), old), ["readOnly.changed"]);
});
test("open vs closed schemas and typed additional properties", () => {
  const open = obj({}),
    closed = obj({}, [], { additionalProperties: false });
  assert.deepEqual(breaks(open, closed), ["additionalProperties.changed"]);
  assert.deepEqual(breaks(closed, open, "response"), ["additionalProperties.changed"]);
  assert.deepEqual(
    breaks(closed, obj({ x: str }, [], { additionalProperties: false }), "response"),
    ["property.added"],
  );
  assert.deepEqual(breaks(obj({ x: str }), closed).includes("property.removed"), true);
  assert.deepEqual(
    diff(obj({ x: str }), open, "response").map((x) => x.severity),
    ["review"],
  );
  assert.deepEqual(
    breaks(
      { ...open, additionalProperties: str },
      { ...open, additionalProperties: { ...str, pattern: "abc" } },
    ),
    ["pattern.changed"],
  );
});
test("local refs resolve per document and preserve usage paths", () => {
  const old = doc(obj({ next: ref, title: str })),
    next = doc(obj({ next: ref, title: { ...str, maxLength: 5 } }));
  const rows = diff(obj({ a: ref, b: ref }), obj({ a: ref, b: ref }), "request", old, next);
  assert.deepEqual(
    rows.map((x) => x.path),
    ["/s/properties/a/properties/title/maxLength", "/s/properties/b/properties/title/maxLength"],
  );
});
test("pointer decoding and own properties only", () => {
  const x = { $ref: "#/defs/a~1b~0c%20d" };
  assert.deepEqual(
    breaks(
      x,
      x,
      "request",
      { defs: { "a/b~c d": str } },
      { defs: { "a/b~c d": { ...str, enum: ["q"] } } },
    ),
    ["enum.narrowed"],
  );
  const base = JSON.parse('{"__proto__":{"type":"string"}}');
  assert.deepEqual(diff({ $ref: "#/__proto__" }, str, "request", base), []);
  for (const ref of [
    "#/constructor",
    "#/toString",
    "#/%xy",
    "#/a~3",
    "https://example.com/schema",
    "host.yaml#/x",
  ])
    assert.equal(diff({ $ref: ref }, str, "request", {})[0].severity, "review");
  assert.equal(diff(ref, str, "request", doc(ref))[0].severity, "review");
});
test("3.1 reference siblings and changed unions get manual review", () => {
  assert.equal(
    diff({ ...ref, minLength: 3 }, ref, "request", doc(str), doc(str))[0].severity,
    "review",
  );
  for (const k of ["oneOf", "allOf", "anyOf"]) {
    const x = { [k]: [ref] };
    assert.deepEqual(diff(x, x, "request", doc(str), doc(str)), []);
    assert.deepEqual(
      diff(x, x, "request", doc(str), doc({ ...str, minLength: 2 })).map((r) => r.severity),
      ["review"],
    );
  }
});
test("boolean schemas and nested arrays", () => {
  assert.deepEqual(breaks(true, false), ["schema.allowed"]);
  assert.deepEqual(breaks(arr(false), arr(true), "response"), ["schema.allowed"]);
});
test("resource limits turn hostile inputs into a bounded review", () => {
  let a = str;
  for (let i = 0; i < 5000; i++) a = arr(a);
  assert.equal(diff(a, a)[0].code, "schema.limit");
  const kv = Array.from({ length: 1000 }, (_, i) => ["field" + i, str]);
  const rows = diff(obj({}), obj(Object.fromEntries(kv)));
  assert.equal(rows.at(-1).code, "schema.limit");
  assert.ok(rows.length <= 501);
});
test("finite domains do not invent unlisted types and values", () => {
  assert.deepEqual(breaks({ enum: ["red"] }, str), []);
  assert.deepEqual(breaks(str, { enum: ["red"] }, "response"), []);
  assert.deepEqual(diff({ enum: [true, false] }, { type: "boolean" }), []);
  assert.deepEqual(
    diff({ type: "integer", exclusiveMaximum: 6 }, { type: "integer", maximum: 5 }),
    [],
  );
});
test("malformed keyword inputs produce a review without invoking implicit object conversions", () => {
  const invalid = JSON.parse('{"toString":null,"valueOf":null}');
  for (const k of ["type", "minItems", "required", "multipleOf", "minimum", "enum"]) {
    const result = diff({ [k]: invalid }, str);
    assert.equal(result[0].severity, "review");
    assert.equal(result[0].code, "schema.invalid");
  }
});
test("projection checks local reference annotations", () => {
  const a = obj({ read: ref }),
    b = { ...a, required: ["read"] };
  const d = doc({ ...str, readOnly: true });
  assert.deepEqual(diff(a, b, "request", d, d), []);
  assert.deepEqual(breaks(b, a, "response", d, d), ["required.removed"]);
  const override = obj({ read: { ...ref, readOnly: true } }, ["read"]);
  assert.deepEqual(breaks(a, override, "request", doc(str), doc(str)), ["readOnly.changed"]);
  assert.deepEqual(breaks(b, override, "request", doc(str), doc(str)), ["readOnly.changed"]);
  assert.deepEqual(diff(override, override, "request", doc(str), doc(str)), []);
});
test("recursive array edges have finite comparison cost even when the other side is open", () => {
  const rows = diff(arr(true), arr(ref), "request", doc(str), doc(arr(ref)));
  assert.deepEqual(
    rows.map((x) => x.code),
    ["type.narrowed"],
  );
});
