// A bounded counterexample search, deliberately narrower than compareSchema.
// Unsupported assertions, uncertain pointers or exhausted budgets give no sample.
const own = (o, k) => Object.hasOwn(o, k);
const record = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const stop = Symbol("no witness");
function check(ok) {
  if (!ok) throw stop;
}
function parts(pointer) {
  check(
    typeof pointer === "string" &&
      pointer.length <= 2048 &&
      pointer.startsWith("/") &&
      !/~(?![01])/.test(pointer),
  );
  const result = pointer
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
  check(result.length <= 48);
  return result;
}
function get(o, k) {
  check(record(o) && own(o, k));
  return o[k];
}
function resolve(doc, raw) {
  for (let i = 0; i < 10; i++) {
    check(record(raw));
    if (!own(raw, "$ref")) return raw;
    const ref = raw.$ref;
    check(
      typeof ref === "string" &&
        ref.length <= 2048 &&
        ref.startsWith("#/") &&
        Object.keys(raw).length === 1,
    );
    let fragment;
    try {
      fragment = decodeURIComponent(ref.slice(1));
    } catch {
      throw stop;
    }
    const path = parts(fragment);
    check(path[0] === "components");
    raw = path.reduce(get, doc);
  }
  throw stop;
}
function parameter(doc, container, index) {
  const list = get(container, "parameters");
  check(Array.isArray(list) && list.length <= 64 && /^(0|[1-9][0-9]*)$/.test(index));
  const param = resolve(doc, list[index]);
  check(
    typeof param.name === "string" &&
      param.name.length <= 256 &&
      ["path", "header", "query", "cookie"].includes(param.in),
  );
  const id = (p) =>
    p.in === "header" && typeof p.name === "string" ? p.name.toLowerCase() : p.name;
  const same = (p) => p.in === param.in && id(p) === id(param);
  check(list.filter((raw) => same(resolve(doc, raw))).length === 1);
  return { param, same };
}
function locate(before, after, change) {
  const p = parts(change.path);
  check(p[0] === "paths");
  const path = p[1],
    item = (d) => {
      const result = get(get(d, "paths"), path);
      check(record(result) && !own(result, "$ref"));
      return result;
    };
  const inherited = p[2] === "parameters";
  check(change.operation === undefined || typeof change.operation === "string");
  const method = inherited ? change.operation?.split(" ")[0]?.toLowerCase() : p[2];
  check(["get", "post", "put", "delete", "head", "options", "trace", "patch"].includes(method));
  if (change.operation) check(change.operation === method.toUpperCase() + " " + path);
  const operation = (d) => get(item(d), method);
  let cursor = inherited ? 2 : 3;
  const section = p[cursor++];
  const docs = [before, after];
  let roots;
  if (section === "parameters") {
    const index = p[cursor++];
    const pair = docs.map((d) => {
      const op = operation(d);
      const result = parameter(d, inherited ? item(d) : op, index);
      if (inherited && op.parameters !== undefined) {
        check(Array.isArray(op.parameters) && op.parameters.length <= 64);
        check(!op.parameters.some((raw) => result.same(resolve(d, raw))));
      }
      check(!own(result.param, "content"));
      return result;
    });
    check(pair[0].same(pair[1].param));
    roots = pair.map(({ param }) => get(param, "schema"));
  } else {
    check(section === "requestBody" || section === "responses");
    const status = section === "responses" ? p[cursor++] : null;
    check(p[cursor++] === "content");
    const media = p[cursor++];
    check(typeof media === "string" && /^application\/(?:[a-z0-9._-]+\+)?json$/i.test(media));
    roots = docs.map((d) => {
      const inner = get(operation(d), section);
      const body = resolve(d, status === null ? inner : get(inner, status));
      const content = get(body, "content");
      check(
        record(content) &&
          Object.keys(content).filter((k) => k.toLowerCase() === media.toLowerCase()).length === 1,
      );
      const description = get(content, media);
      check(record(description) && !own(description, "$ref"));
      return get(description, "schema");
    });
  }
  check(p[cursor++] === "schema" && p.length > cursor);
  return {
    roots,
    target: p.slice(cursor),
    direction: section === "responses" ? "response" : "request",
  };
}

const keywords = new Set([
  "type",
  "enum",
  "const",
  "nullable",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "title",
  "description",
  "default",
  "examples",
  "example",
  "deprecated",
  "$comment",
]);
const validTypes = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);
const scalar = (v) =>
  v === null ||
  typeof v === "boolean" ||
  (typeof v === "string" && v.length <= 128) ||
  (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e12);
const kind = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const isType = (s, v) => s.types.has(kind(v)) || (Number.isInteger(v) && s.types.has("integer"));

// Compile both whole schemas before generating anything. Even unsupported
// optional branches are declined rather than treated as unconstrained.
function compile(doc, raw, budget, depth = 0) {
  check(depth <= 12 && --budget.nodes >= 0);
  const s = resolve(doc, raw);
  const keys = Object.keys(s);
  check(keys.length <= 32 && keys.every((k) => keywords.has(k)));
  const legacy = typeof doc.openapi === "string" && doc.openapi.startsWith("3.0.");
  const types = Array.isArray(s.type) ? s.type : s.type === undefined ? [...validTypes] : [s.type];
  check(types.length > 0 && types.length <= 7 && types.every((t) => validTypes.has(t)));
  if (legacy) check(!Array.isArray(s.type) && s.type !== "null" && !own(s, "const"));
  if (own(s, "nullable"))
    check(legacy && typeof s.nullable === "boolean" && typeof s.type === "string");
  const result = { s, types: new Set(types), props: new Map(), required: new Set() };
  if (s.nullable) result.types.add("null");
  if (own(s, "enum"))
    check(
      Array.isArray(s.enum) && s.enum.length > 0 && s.enum.length <= 64 && s.enum.every(scalar),
    );
  if (own(s, "const")) check(scalar(s.const));
  for (const k of ["minimum", "maximum"])
    if (own(s, k)) check(Number.isSafeInteger(s[k]) && Math.abs(s[k]) <= 1e12);
  for (const k of ["exclusiveMinimum", "exclusiveMaximum"])
    if (own(s, k)) {
      const other = k === "exclusiveMinimum" ? "minimum" : "maximum";
      check(
        legacy
          ? typeof s[k] === "boolean" && own(s, other)
          : Number.isSafeInteger(s[k]) && Math.abs(s[k]) <= 1e12,
      );
    }
  for (const k of ["minItems", "maxItems", "minLength", "maxLength"])
    if (own(s, k)) check(Number.isSafeInteger(s[k]) && s[k] >= 0);
  if (own(s, "additionalProperties")) check(typeof s.additionalProperties === "boolean");
  if (own(s, "properties")) {
    check(record(s.properties));
    const names = Object.keys(s.properties);
    check(names.length <= 32);
    for (const name of names) {
      check(name.length <= 96);
      result.props.set(name, compile(doc, s.properties[name], budget, depth + 1));
    }
  }
  if (own(s, "required")) {
    check(Array.isArray(s.required) && s.required.length <= 32);
    for (const k of s.required) {
      check(typeof k === "string" && result.props.has(k));
      result.required.add(k);
    }
  }
  if (own(s, "items")) result.items = compile(doc, s.items, budget, depth + 1);
  return result;
}

// Return every failing assertion at its usage path. Array items share the
// same schema path, even when there are several elements in the example.
function errors(schema, value, path = [], out = []) {
  const { s, props, items, required } = schema;
  const fail = (...suffix) => out.push([...path, ...suffix]);
  if (!isType(schema, value)) fail("type");
  if (s.enum && !s.enum.includes(value)) fail("enum");
  if (own(s, "const") && s.const !== value) fail("const");
  if (typeof value === "number") {
    if (value < s.minimum) fail("minimum");
    if (value > s.maximum) fail("maximum");
    if (
      s.exclusiveMinimum === true
        ? value === s.minimum
        : typeof s.exclusiveMinimum === "number" && value <= s.exclusiveMinimum
    )
      fail("exclusiveMinimum");
    if (
      s.exclusiveMaximum === true
        ? value === s.maximum
        : typeof s.exclusiveMaximum === "number" && value >= s.exclusiveMaximum
    )
      fail("exclusiveMaximum");
  }
  if (typeof value === "string") {
    const n = Array.from(value).length;
    if (n < s.minLength) fail("minLength");
    if (n > s.maxLength) fail("maxLength");
  }
  if (Array.isArray(value)) {
    if (value.length < s.minItems) fail("minItems");
    if (value.length > s.maxItems) fail("maxItems");
    if (items) for (const item of value) errors(items, item, [...path, "items"], out);
  } else if (record(value)) {
    for (const k of required) if (!own(value, k)) fail("properties", k);
    for (const k of Object.keys(value)) {
      if (props.has(k)) errors(props.get(k), value[k], [...path, "properties", k], out);
      else if (s.additionalProperties === false) fail("properties", k);
    }
  }
  return out;
}

function leaves(a, b, key) {
  const s = a.s,
    other = b?.s ?? {};
  if (s.enum) return s.enum;
  if (own(s, "const")) return [s.const];
  const values = [];
  if (a.types.has("integer") || a.types.has("number")) {
    values.push(0, 1, -1);
    for (const limit of [
      other[key],
      s.minimum,
      s.maximum,
      s.exclusiveMinimum,
      s.exclusiveMaximum,
      other.minimum,
      other.maximum,
    ])
      if (typeof limit === "number")
        values.push(limit, limit + 1, limit - 1, limit + 0.5, limit - 0.5);
    values.push(0.5);
    if (other.enum) for (let i = 2; i <= other.enum.length + 1; i++) values.push(i);
  }
  if (a.types.has("string")) {
    const lengths = [
      Math.max(1, s.minLength ?? 0),
      0,
      s.minLength,
      other.minLength - 1,
      other.maxLength + 1,
    ];
    for (const n of lengths)
      if (Number.isInteger(n) && n >= 0 && n <= 96) values.push("x".repeat(n));
    for (const c of ["a", "b", "c"])
      values.push(c.repeat(Math.max(1, Math.min(96, s.minLength ?? 1))));
  }
  if (a.types.has("boolean")) values.push(false, true);
  if (a.types.has("null")) values.push(null);
  return values;
}

function synthesize(a, b, target, code, budget) {
  check(--budget.nodes >= 0);
  const key = target[0],
    s = a.s;
  check(!target.length || b);
  if (
    key === "properties" ||
    ((!target.length || key === "type") && a.types.size === 1 && a.types.has("object"))
  ) {
    const name = target[1];
    const names = new Set(a.required);
    const omit = target.length === 2 && (code === "required.added" || code === "required.removed");
    if (omit) check(!a.required.has(name) && b.required.has(name));
    // Keep unrelated obligations of both versions where possible.
    for (const k of b?.required ?? []) if (a.props.has(k) && !(omit && name === k)) names.add(k);
    if (name !== undefined && !omit) names.add(name);
    const entries = [];
    for (const k of names) {
      check(a.props.has(k));
      const sub = k === name ? target.slice(2) : [];
      entries.push([k, synthesize(a.props.get(k), b?.props.get(k), sub, code, budget)]);
    }
    return Object.fromEntries(entries);
  }
  if (
    key === "items" ||
    key === "minItems" ||
    key === "maxItems" ||
    ((!target.length || key === "type") && a.types.size === 1 && a.types.has("array"))
  ) {
    let count = Math.max(key === "items" ? 1 : 0, s.minItems ?? 0);
    if (key === "maxItems") count = Math.max(count, b.s.maxItems + 1);
    check(Number.isInteger(count) && count <= 6 && (!count || a.items));
    return Array.from({ length: count }, (_, i) =>
      synthesize(
        a.items,
        b?.items,
        key === "items" && i === 0 ? target.slice(1) : [],
        code,
        budget,
      ),
    );
  }
  check(target.length <= 1);
  let fallback;
  for (const v of leaves(a, b, key)) {
    if (errors(a, v).length) continue;
    if (!b) return v;
    const issues = errors(b, v);
    if (!target.length && !issues.length) return v;
    if (
      target.length &&
      issues.some((row) => row[0] === key || (key === "nullable" && row[0] === "type"))
    )
      return v;
    if (fallback === undefined) fallback = v;
  }
  check(!target.length && fallback !== undefined);
  return fallback;
}

/** Produce a checked example at the schema root, never a full HTTP message. */
export function witness(beforeDoc, afterDoc, change) {
  if (change?.severity !== "breaking") return null;
  try {
    for (const doc of [beforeDoc, afterDoc]) {
      check(record(doc) && !own(doc, "jsonSchemaDialect") && !own(doc, "$id"));
      check(
        doc.openapi === undefined ||
          (typeof doc.openapi === "string" && /^3\.[01]\./.test(doc.openapi)),
      );
    }
    const { roots, target, direction } = locate(beforeDoc, afterDoc, change);
    const budget = { nodes: 160 };
    const pair = [compile(beforeDoc, roots[0], budget), compile(afterDoc, roots[1], budget)];
    const [source, destination] = direction === "request" ? pair : pair.reverse();
    const value = synthesize(source, destination, target, change.code, { nodes: 48 });
    check(JSON.stringify(value).length <= 1024);
    if (target.at(-1) === "nullable" && change.code?.startsWith("nullable."))
      target[target.length - 1] = "type";
    check(errors(source, value).length === 0);
    const rejected = errors(destination, value);
    check(
      rejected.length &&
        rejected.every(
          (row) => row.length === target.length && row.every((key, i) => key === target[i]),
        ),
    );
    return { direction, value };
  } catch (e) {
    if (e === stop) return null;
    throw e;
  }
}
