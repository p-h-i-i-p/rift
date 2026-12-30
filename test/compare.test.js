import test from "node:test";
import assert from "node:assert/strict";
import { compare } from "../src/compare.js";

const response = { description: "OK" };
const doc = (op = {}, opts = {}) => ({
  openapi: "3.1.0",
  info: { title: "Tests", version: "1" },
  paths: { "/pets": { get: { responses: { 200: response }, ...op } } },
  ...opts,
});
const json = (schema) => ({ content: { "application/json": { schema } } });
const param = { in: "query", name: "limit", schema: { type: "integer" } };
const result = (a, b) => compare(a, b).map((c) => [c.severity, c.code]);

test("rejects invalid input with a useful side and field", () => {
  assert.throws(() => compare(null, doc()), /Baseline.*object/);
  assert.throws(() => compare(doc(), { openapi: "2.0" }), /Candidate.*3.0/);
  assert.throws(
    () => compare(doc(), doc({}, { paths: [] })),
    /Candidate.*paths/,
  );
  assert.throws(
    () => compare(doc(), doc({}, { paths: { "/x": { get: "no" } } })),
    /operation object/,
  );
});

test("removals and additions identify operation and use escaped pointers", () => {
  const baseline = doc(
    {},
    { paths: { "/a~/b": { post: { responses: { 201: response } } } } },
  );
  const findings = compare(baseline, doc());
  assert.deepEqual(
    findings.map(({ operation, path, severity }) => [
      operation,
      path,
      severity,
    ]),
    [
      ["POST /a~/b", "/paths/~1a~0~1b/post", "breaking"],
      ["GET /pets", "/paths/~1pets/get", "info"],
    ],
  );
});

test("deprecation and operationId are visible even without a wire change", () => {
  const before = doc({ operationId: "list" }),
    after = doc({ operationId: "search", deprecated: true });
  assert.deepEqual(result(before, after), [
    ["review", "operation.id"],
    ["info", "operation.deprecated"],
  ]);
});

test("path-item parameter inherits unless the operation overrides it", () => {
  const before = doc({ parameters: [param] });
  before.paths["/pets"].parameters = [{ ...param, required: true }];
  const after = structuredClone(before);
  delete after.paths["/pets"].get.parameters;
  const findings = compare(before, after);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "breaking");
  assert.equal(findings[0].path, "/paths/~1pets/parameters/0/required");
});

test("renamed path placeholders keep matching by position", () => {
  const byId = (name) =>
    doc(
      {},
      {
        paths: {
          ["/pets/{" + name + "}"]: {
            parameters: [
              { in: "path", name, required: true, schema: { type: "integer" } },
            ],
            get: { responses: { 200: response } },
          },
        },
      },
    );
  assert.deepEqual(result(byId("petId"), byId("id")), [
    ["review", "path.renamed"],
  ]);
});

test("header identities are case insensitive, query identities are case sensitive", () => {
  const make = (name) =>
    doc({
      parameters: [
        { ...param, name, in: "header" },
        { ...param, name },
      ],
    });
  assert.deepEqual(result(make("ID"), make("id")), [
    ["review", "parameter.removed"],
    ["info", "parameter.added"],
  ]);
});

test("added parameters distinguish required and optional", () => {
  const after = doc({
    parameters: [param, { ...param, required: true, name: "locale" }],
  });
  assert.deepEqual(result(doc(), after), [
    ["info", "parameter.added"],
    ["breaking", "parameter.added"],
  ]);
});

test("local references and pointer escapes work across path item, body and response", () => {
  const make = (required) =>
    doc(
      {},
      {
        paths: { "/animals": { $ref: "#/components/pathItems/animal" } },
        components: {
          pathItems: {
            animal: {
              post: {
                requestBody: { $ref: "#/components/requestBodies/b~1a~0b" },
                responses: { 200: { $ref: "#/components/responses/Ok" } },
              },
            },
          },
          requestBodies: { "b/a~b": { required, ...json({ type: "string" }) } },
          responses: {
            Ok: {
              description: "OK",
              headers: {
                "X-Total": { required: !required, schema: { type: "integer" } },
              },
            },
          },
        },
      },
    );
  assert.deepEqual(result(make(false), make(true)), [
    ["breaking", "requestBody.required"],
    ["breaking", "header.required"],
  ]);
});

test("cycles, unknown and external references are reviewable, not a fake removal", () => {
  const make = (ref) =>
    doc(
      { parameters: [{ $ref: ref }] },
      {
        components: {
          parameters: { Loop: { $ref: "#/components/parameters/Loop" } },
        },
      },
    );
  const old = doc({ parameters: [param] });
  for (const ref of [
    "#/components/parameters/Loop",
    "#/invalid",
    "https://example.invalid/a",
    "#/constructor",
    "#/%zz",
  ]) {
    const changes = compare(old, make(ref));
    assert.equal(changes.length, 1);
    assert.equal(changes[0].severity, "review");
    assert.match(changes[0].code, /^ref\./);
  }
});

test("new required request body breaks existing callers, optional body does not", () => {
  const optional = doc({ requestBody: json({ type: "integer" }) });
  const required = doc({
    requestBody: { required: true, ...json({ type: "integer" }) },
  });
  assert.deepEqual(result(doc(), optional), [["info", "requestBody.added"]]);
  assert.deepEqual(result(doc(), required), [
    ["breaking", "requestBody.added"],
  ]);
  assert.deepEqual(result(required, doc()), [
    ["breaking", "requestBody.removed"],
  ]);
});

test("request and response enum changes have opposite compatibility", () => {
  const make = (values) => {
    const media = json({ type: "string", enum: values });
    return doc({
      requestBody: media,
      responses: { 200: { ...response, ...media } },
    });
  };
  const changes = compare(make(["cat"]), make(["cat", "dog"]));
  assert.equal(changes.length, 2);
  assert.deepEqual(
    changes.map((c) => c.severity),
    ["info", "breaking"],
  );
  assert.match(
    changes[0].path,
    /requestBody\/content\/application~1json\/schema/,
  );
  assert.match(
    changes[1].path,
    /responses\/200\/content\/application~1json\/schema/,
  );
});

test("media matching ignores case and handles wildcard requests", () => {
  const make = (type) =>
    doc({
      requestBody: { content: { [type]: { schema: { type: "integer" } } } },
    });
  assert.deepEqual(
    compare(make("Application/JSON"), make("application/json")),
    [],
  );
  assert.deepEqual(result(make("application/json"), make("application/*")), [
    ["info", "request.media.added"],
  ]);
  assert.ok(
    compare(make("application/*"), make("application/json")).some(
      (c) => c.severity === "breaking",
    ),
  );
});

test("new specific responses are checked against previous status ranges", () => {
  const before = doc({
    responses: { "2XX": { ...response, ...json({ type: "string" }) } },
  });
  const after = structuredClone(before);
  after.paths["/pets"].get.responses[201] = {
    ...response,
    ...json({ type: "integer" }),
  };
  const changes = compare(before, after);
  assert.ok(
    changes.some((c) => c.code === "response.added" && c.severity === "review"),
  );
  assert.ok(
    changes.some(
      (c) =>
        c.path.includes("/responses/201/content/") && c.severity === "breaking",
    ),
  );
});

test("removing an explicit success is breaking unless covered by default", () => {
  assert.deepEqual(result(doc(), doc({ responses: {} })), [
    ["breaking", "response.removed"],
  ]);
  assert.equal(
    compare(doc(), doc({ responses: { default: response } })).some(
      (c) => c.severity === "breaking",
    ),
    false,
  );
});

const components = {
  securitySchemes: {
    api: { type: "apiKey", name: "X-API", in: "header" },
    oauth: { type: "oauth2", flows: {} },
  },
};
const secured = (security) => doc({}, { components, security });
test("security matches OR alternatives, AND requirements, scopes, and public access", () => {
  const a = secured([{ api: [] }, { oauth: ["read"] }]);
  const b = secured([{ oauth: ["read", "write"], api: [] }]);
  assert.deepEqual(result(a, b), [["breaking", "security.tightened"]]);
  assert.deepEqual(result(b, a), [["review", "security.relaxed"]]);
  assert.deepEqual(result(a, secured([{ oauth: ["read"] }, { api: [] }])), []);
  assert.deepEqual(result(secured([{}]), a), [
    ["breaking", "security.tightened"],
  ]);
});

test("operation-level [] disables inherited security and scheme identity matters", () => {
  const a = secured([{ api: [] }]);
  const b = structuredClone(a);
  b.components.securitySchemes.api.in = "query";
  assert.deepEqual(result(a, b), [["breaking", "security.scheme"]]);
  for (const d of [a, b]) d.paths["/pets"].get.security = [];
  assert.deepEqual(result(a, b), []);
});

test("identical valid contracts and documentation-only edits yield no findings and no mutations", () => {
  const a = doc(
    { parameters: [param], summary: "Original" },
    { openapi: "3.0.3" },
  );
  const saved = structuredClone(a);
  assert.deepEqual(compare(a, a), []);
  assert.deepEqual(
    compare(
      a,
      doc({ parameters: [{ ...param, description: "text" }], summary: "New" }),
    ),
    [],
  );
  assert.deepEqual(a, saved);
});

test("security alternatives are order-independent and large tables require review", () => {
  const both = secured([{ oauth: ["read", "write"], api: [] }]);
  assert.deepEqual(
    result(both, secured([{ api: [], oauth: ["write", "read"] }])),
    [],
  );
  const many = secured(Array.from({ length: 500 }, () => ({ api: [] })));
  assert.deepEqual(result(many, many), [["review", "security.limit"]]);
});

test("reference pointers support escaped separators and reject invalid escapes", () => {
  const make = (ref) =>
    doc(
      { parameters: [{ $ref: ref }] },
      { components: { parameters: { limit: param } } },
    );
  assert.deepEqual(
    result(
      make("#%2Fcomponents%2Fparameters%2Flimit"),
      doc({ parameters: [param] }),
    ),
    [],
  );
  assert.deepEqual(
    result(
      make("#/components/parameters/~invalid"),
      doc({ parameters: [param] }),
    ),
    [["review", "ref.unresolved"]],
  );
});

test("serialization changes and tighter constraints identify the parameter by name", () => {
  const before = doc({ parameters: [param] });
  const after = doc({
    parameters: [
      {
        ...param,
        style: "form",
        explode: false,
        schema: { ...param.schema, maximum: 10 },
      },
    ],
  });
  const changes = compare(before, after);
  assert.equal(changes.length, 2);
  assert.ok(changes.every((c) => c.message.includes("limit")));
  assert.deepEqual(
    changes.map((c) => c.severity),
    ["review", "breaking"],
  );
});

test("response content and required header removals are breaking", () => {
  const old = doc({
    responses: {
      200: {
        ...response,
        ...json({ type: "string" }),
        headers: { "X-Count": { required: true, schema: { type: "integer" } } },
      },
    },
  });
  assert.deepEqual(result(old, doc()), [
    ["breaking", "response.media.removed"],
    ["breaking", "header.removed"],
  ]);
});

test("missing parameters behind a broken candidate ref cannot imply a removal", () => {
  const old = doc({ parameters: [param] });
  const after = doc({
    parameters: [
      { $ref: "#/components/parameters/missing" },
      { ...param, name: "q", required: true },
    ],
  });
  assert.deepEqual(result(old, after), [
    ["review", "ref.unresolved"],
    ["breaking", "parameter.added"],
  ]);
});

test("reused components cannot amplify a small change into an unbounded report", () => {
  const routes = Object.fromEntries(
    Array.from({ length: 110 }, (_, i) => [
      "/group/" + i,
      { $ref: "#/components/pathItems/shared" },
    ]),
  );
  const make = (name) =>
    doc(
      {},
      {
        paths: routes,
        components: {
          pathItems: {
            shared: {
              get: {
                responses: { 200: response },
                parameters: name ? [{ ...param, name }] : [],
              },
            },
          },
        },
      },
    );
  assert.throws(
    () => compare(make(), make("x".repeat(80000))),
    /report size limit/,
  );
});

test("invalid operation IDs and reference objects have clear diagnostics", () => {
  const bad = { toString: "not callable" };
  assert.throws(() => compare(doc(), doc({ operationId: bad })), /operationId/);
  assert.deepEqual(result(doc(), doc({ parameters: [{ $ref: bad }] })), [
    ["review", "ref.unresolved"],
  ]);
});
