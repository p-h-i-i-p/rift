import { compareSchema } from "./schema.js";

const methods = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
];
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const keys = (obj) => Object.keys(obj || {}).sort();
const fields = (obj) => keys(obj).filter((k) => !/^x-/i.test(k));
const pointer = (base, ...parts) =>
  base +
  parts
    .map((p) => "/" + String(p).replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("");
const union = (a, b) => [...new Set([...a.keys(), ...b.keys()])].sort();
const lower = (s) => s.toLowerCase();
const template = (path) => path.replace(/\{[^{}]+\}/g, "{}");
const same = (a, b) =>
  a === b ||
  (record(a) &&
    record(b) &&
    keys(a).length === keys(b).length &&
    keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))) ||
  (Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((v, i) => same(v, b[i])));

function validate(doc, side) {
  if (!record(doc))
    throw new TypeError(side + " document must be a JSON object.");
  if (
    typeof doc.openapi !== "string" ||
    !/^3\.[01]\.\d+(?:[-+][\w.+-]+)?$/.test(doc.openapi)
  )
    throw new TypeError(
      side +
        ' document must specify an OpenAPI 3.0.x or 3.1.x version in "openapi".',
    );
  if (!record(doc.paths))
    throw new TypeError(side + ' document must include a "paths" object.');
  if ("components" in doc && !record(doc.components))
    throw new TypeError(side + " components must be an object.");
  if ("security" in doc && !Array.isArray(doc.security))
    throw new TypeError(side + " security must be an array.");
  const seen = new Set();
  for (const path of fields(doc.paths)) {
    if (!path.startsWith("/") || !record(doc.paths[path]))
      throw new TypeError(
        side + " has an invalid path item at " + pointer("/paths", path) + ".",
      );
    if (seen.has(template(path)))
      throw new TypeError(
        side + " has ambiguous path templates for " + path + ".",
      );
    seen.add(template(path));
  }
}

// Only follow in-document JSON pointers. A failed lookup must never create a
// fictional removal in a subtree we cannot inspect.
function resolve(doc, value, path, emit) {
  const seen = new Set();
  while (record(value) && Object.hasOwn(value, "$ref")) {
    const ref = value.$ref;
    if (seen.size >= 128) {
      emit(
        "review",
        "ref.limit",
        path,
        "Reference chain exceeds 128 links. Verify this object manually.",
      );
      return null;
    }
    if (typeof ref !== "string" || !ref.startsWith("#")) {
      emit(
        "review",
        "ref.unresolved",
        path,
        "Cannot inspect reference " +
          (typeof ref === "string" ? ref : "(invalid reference)") +
          ". Only local JSON pointers are followed.",
      );
      return null;
    }
    if (
      fields(value).some((k) => !["$ref", "summary", "description"].includes(k))
    )
      emit(
        "review",
        "ref.siblings",
        path,
        "Only the referenced object was compared. Inspect sibling fields manually.",
      );
    if (seen.has(ref)) {
      emit("review", "ref.cycle", path, "Circular reference at " + ref + ".");
      return null;
    }
    seen.add(ref);
    try {
      const fragment = decodeURIComponent(ref.slice(1));
      if (!fragment.startsWith("/") || /~(?![01])/.test(fragment))
        throw new Error("Invalid pointer");
      const parts = fragment.slice(1).split("/");
      value = doc;
      for (const token of parts) {
        const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
        if (
          value == null ||
          typeof value !== "object" ||
          !Object.hasOwn(value, key)
        ) {
          value = null;
          break;
        }
        value = value[key];
      }
    } catch {
      value = null;
    }
    if (!record(value)) {
      emit(
        "review",
        "ref.unresolved",
        path,
        "Cannot resolve local reference " + ref + ".",
      );
      return null;
    }
  }
  if (!record(value)) {
    emit(
      "review",
      "object.invalid",
      path,
      "Expected an OpenAPI object. Check this part of the definition.",
    );
    return null;
  }
  return value;
}

function parameters(doc, item, op, route, at, emit) {
  const result = new Map();
  const pathNames = Array.from(route.matchAll(/\{([^{}]+)\}/g), (m) => m[1]);
  let incomplete = false;
  for (const [source, base] of [
    [item, pointer("/paths", route)],
    [op, at],
  ]) {
    if (!Object.hasOwn(source, "parameters")) continue;
    if (!Array.isArray(source.parameters)) {
      emit(
        "review",
        "parameters.invalid",
        base + "/parameters",
        "Expected an array of parameters.",
      );
      incomplete = true;
      continue;
    }
    source.parameters.forEach((raw, i) => {
      const path = pointer(base, "parameters", i);
      const param = resolve(doc, raw, path, emit);
      if (!param) {
        incomplete = true;
        return;
      }
      if (
        typeof param.name !== "string" ||
        !["query", "path", "cookie", "header"].includes(param.in)
      ) {
        emit(
          "review",
          "parameter.invalid",
          path,
          "Parameter needs a valid name and location.",
        );
        incomplete = true;
        return;
      }
      const name = param.in === "header" ? lower(param.name) : param.name;
      if (
        param.in === "header" &&
        ["accept", "authorization", "content-type"].includes(name)
      )
        return;
      const position = param.in === "path" ? pathNames.indexOf(name) : -1;
      // Operation parameters override by name/location. Path placeholders
      // match by position across different versions of the same route.
      const key = param.in + ":" + (position < 0 ? name : position);
      result.set(key, { param, path });
    });
  }
  return { result, incomplete };
}

function serialization(p) {
  const style =
    p.style || (["query", "cookie"].includes(p.in) ? "form" : "simple");
  return [
    style,
    p.explode ?? style === "form",
    !!p.allowReserved,
    !!p.allowEmptyValue,
  ];
}

function compareParameters(ctx, before, after) {
  const { emit, schema, content } = ctx;
  for (const key of union(before.result, after.result)) {
    const old = before.result.get(key),
      next = after.result.get(key);
    const a = old?.param,
      b = next?.param;
    const p = b || a;
    const path = (next || old).path;
    const label = p.in + ' parameter "' + p.name + '"';
    const required = p.in === "path" || p.required === true;
    if (!a) {
      if (!before.incomplete)
        emit(
          required ? "breaking" : "info",
          "parameter.added",
          path,
          "Added " + (required ? "required " : "optional ") + label + ".",
        );
      continue;
    }
    if (!b) {
      if (!after.incomplete)
        emit(
          "review",
          "parameter.removed",
          path,
          "Removed " + label + ". Existing callers may still send it.",
        );
      continue;
    }
    if (p.in !== "path" && !!a.required !== !!b.required)
      emit(
        required ? "breaking" : "info",
        "parameter.required",
        path + "/required",
        label + " is now " + (required ? "required." : "optional."),
      );
    if (!same(serialization(a), serialization(b)))
      emit(
        "review",
        "parameter.serialization",
        path,
        "The wire format of " + label + " changed.",
      );
    if (a.content || b.content) {
      if (a.content && b.content) content(a, b, "request", path);
      else
        emit(
          "review",
          "parameter.encoding",
          path,
          "Encoding changed for " + label + ".",
        );
    } else schema(a, b, "request", path, label);
  }
}

// A security array is OR. Entries inside one requirement are AND. A previous
// client still works if any new alternative accepts a subset of its credentials.
function alternatives(value) {
  if (!Array.isArray(value)) return null;
  for (const alt of value) {
    if (
      !record(alt) ||
      !Object.values(alt).every(
        (scopes) =>
          Array.isArray(scopes) && scopes.every((s) => typeof s === "string"),
      )
    )
      return null;
  }
  return value.length ? value : [{}];
}

function permits(choices, credentials) {
  return choices.some((alt) =>
    alt.every(
      ([name, scopes]) =>
        credentials.has(name) &&
        scopes.every((scope) => credentials.get(name).has(scope)),
    ),
  );
}

function allowsAll(requirements, previous) {
  const choices = requirements.map((alt) => Object.entries(alt));
  return previous.every((alt) =>
    permits(
      choices,
      new Map(
        Object.entries(alt).map(([name, scopes]) => [name, new Set(scopes)]),
      ),
    ),
  );
}

function compareAuth(ctx, oldOp, nextOp, at) {
  const { beforeDoc, afterDoc, emit } = ctx;
  const a = alternatives(oldOp.security ?? beforeDoc.security ?? []);
  const b = alternatives(nextOp.security ?? afterDoc.security ?? []);
  const path = Object.hasOwn(nextOp, "security")
    ? at + "/security"
    : "/security";
  if (!a || !b) {
    emit(
      "review",
      "security.invalid",
      path,
      "Cannot interpret the security requirements.",
    );
    return;
  }
  const weight = (alternatives) =>
    alternatives.reduce(
      (total, alt) =>
        total + 1 + Object.values(alt).reduce((n, s) => n + 1 + s.length, 0),
      0,
    );
  if (weight(a) * b.length + weight(b) * a.length > 250000) {
    emit(
      "review",
      "security.limit",
      path,
      "Too many security alternatives to compare exhaustively.",
    );
    return;
  }
  const rejected = !allowsAll(b, a);
  if (rejected)
    emit(
      "breaking",
      "security.tightened",
      path,
      "At least one previously accepted credential or scope combination no longer works.",
    );
  if (!allowsAll(a, b))
    emit(
      "review",
      "security.relaxed",
      path,
      "New credential combinations are allowed. Verify the intended access policy.",
    );
  const used = new Set(a.flatMap(keys));
  for (const name of [...new Set(b.flatMap(keys))].sort()) {
    if (!used.has(name)) continue;
    const base = pointer("/components/securitySchemes", name);
    const prev = beforeDoc.components?.securitySchemes,
      next = afterDoc.components?.securitySchemes;
    if (!Object.hasOwn(prev || {}, name) || !Object.hasOwn(next || {}, name)) {
      emit(
        "review",
        "security.undefined",
        base,
        'Cannot verify security scheme "' + name + '" in both documents.',
      );
      continue;
    }
    const x = resolve(beforeDoc, prev[name], base, emit);
    const y = resolve(afterDoc, next[name], base, emit);
    if (!x || !y) continue;
    const identity = (s) => [
      s.type,
      s.in,
      s.in === "header" && typeof s.name === "string" ? lower(s.name) : s.name,
      typeof s.scheme === "string" ? lower(s.scheme) : s.scheme,
      s.openIdConnectUrl,
    ];
    if (!same(identity(x), identity(y)))
      emit(
        "breaking",
        "security.scheme",
        base,
        'Credential format or location changed for "' + name + '".',
      );
    else if (!same(x.flows, y.flows))
      emit(
        "review",
        "security.flows",
        base,
        'OAuth flows or scopes changed for "' + name + '".',
      );
  }
}

function indexed(obj, normalize = lower) {
  return new Map(keys(obj).map((k) => [normalize(k), k]));
}

function mediaFallback(map, type) {
  for (const candidate of [type, type.split("/")[0] + "/*", "*/*"]) {
    if (map.has(candidate)) return map.get(candidate);
  }
}

function compareContent(ctx, old, next, direction, base) {
  const { emit, schema } = ctx;
  const path = base + "/content";
  const a = indexed(old.content),
    b = indexed(next.content);
  const request = direction === "request";
  const pairs = new Set();
  function inspect(x, y) {
    const id = JSON.stringify([x, y]);
    if (pairs.has(id)) return;
    pairs.add(id);
    const at = pointer(path, y);
    const l = old.content[x],
      r = next.content[y];
    if (!record(l) || !record(r)) {
      emit("review", "media.invalid", at, "Expected a media type object.");
      return;
    }
    schema(l, r, direction, at);
    if (!same(l.encoding, r.encoding))
      emit("review", "media.encoding", at, "Encoding changed for " + y + ".");
  }
  for (const [type, name] of a) {
    const match = mediaFallback(b, type);
    if (!match)
      emit(
        "breaking",
        direction + ".media.removed",
        pointer(path, name),
        "No longer declares " + name + " as a " + direction + " media type.",
      );
    else inspect(name, match);
  }
  for (const [type, name] of b) {
    if (a.has(type)) continue;
    const prior = mediaFallback(a, type);
    if (prior) inspect(prior, name);
    else
      emit(
        request ? "info" : "review",
        direction + ".media.added",
        pointer(path, name),
        "Added " + direction + " media type " + name + ".",
      );
  }
}

function compareBody(ctx, old, next, at) {
  const { beforeDoc, afterDoc, emit, content } = ctx;
  const path = at + "/requestBody";
  if (old.requestBody === undefined && next.requestBody === undefined) return;
  if (next.requestBody === undefined) {
    emit(
      "breaking",
      "requestBody.removed",
      path,
      "The operation no longer declares support for a request body.",
    );
    return;
  }
  const b = resolve(afterDoc, next.requestBody, path, emit);
  if (!b) return;
  if (old.requestBody === undefined) {
    emit(
      b.required ? "breaking" : "info",
      "requestBody.added",
      path,
      "Added a" + (b.required ? " required" : "n optional") + " request body.",
    );
    return;
  }
  const a = resolve(beforeDoc, old.requestBody, path, emit);
  if (!a) return;
  if (!!a.required !== !!b.required)
    emit(
      b.required ? "breaking" : "info",
      "requestBody.required",
      path + "/required",
      "The request body is now " + (b.required ? "required." : "optional."),
    );
  content(a, b, "request", path);
}

function compareHeaders(ctx, old, next, at) {
  const { beforeDoc, afterDoc, emit, schema, content } = ctx;
  const a = indexed(old.headers),
    b = indexed(next.headers);
  for (const key of union(a, b)) {
    if (key === "content-type") continue;
    const name = b.get(key) ?? a.get(key);
    const path = pointer(at, "headers", name);
    if (!a.has(key)) {
      emit(
        "info",
        "header.added",
        path,
        'Added response header "' + name + '".',
      );
      continue;
    }
    const x = resolve(beforeDoc, old.headers[a.get(key)], path, emit);
    if (!x) continue;
    if (!b.has(key)) {
      emit(
        x.required ? "breaking" : "review",
        "header.removed",
        path,
        'Removed response header "' + name + '".',
      );
      continue;
    }
    const y = resolve(afterDoc, next.headers[name], path, emit);
    if (!y) continue;
    if (!!x.required !== !!y.required)
      emit(
        y.required ? "info" : "breaking",
        "header.required",
        path + "/required",
        'Response header "' +
          name +
          '" is now ' +
          (y.required ? "required." : "optional."),
      );
    if (x.content || y.content) content(x, y, "response", path);
    else schema(x, y, "response", path);
  }
}

function compareResponses(ctx, old, next, at) {
  const { beforeDoc, afterDoc, emit, content } = ctx;
  const a = old.responses,
    b = next.responses;
  const path = at + "/responses";
  if (!record(a) || !record(b)) {
    emit(
      "review",
      "responses.invalid",
      path,
      "Expected a responses object in both operations.",
    );
    return;
  }
  const statuses = new Set([...fields(a), ...fields(b)]);
  const fallback = (obj, code) =>
    [code, code[0] + "XX", "default"].find((k) => Object.hasOwn(obj, k));
  for (const status of [...statuses].sort()) {
    const x = fallback(a, status),
      y = fallback(b, status);
    const base = pointer(path, status);
    if (status !== y) {
      const success = /^2/.test(status);
      emit(
        success && !y ? "breaking" : "review",
        "response.removed",
        base,
        "Removed explicit response " +
          status +
          (y ? " (now covered by " + y + ")." : "."),
      );
    }
    if (status !== x)
      emit(
        "review",
        "response.added",
        base,
        "Added response " + status + ". Verify client handling.",
      );
    if (!x || !y) continue;
    const l = resolve(beforeDoc, a[x], base, emit),
      r = resolve(afterDoc, b[y], base, emit);
    if (!l || !r) continue;
    content(l, r, "response", base);
    compareHeaders(ctx, l, r, base);
  }
}

function compareOperation(ctx, left, right, route, at, old, next) {
  const { emit, beforeDoc, afterDoc } = ctx;
  if (old.operationId !== next.operationId)
    emit(
      old.operationId ? "review" : "info",
      "operation.id",
      at + "/operationId",
      "Operation ID changed from " +
        (old.operationId || "(none)") +
        " to " +
        (next.operationId || "(none)") +
        ". Check generated clients.",
    );
  if (!!old.deprecated !== !!next.deprecated)
    emit(
      "info",
      "operation.deprecated",
      at + "/deprecated",
      next.deprecated ? "Marked deprecated." : "Removed deprecation.",
    );
  compareAuth(ctx, old, next, at);
  compareParameters(
    ctx,
    parameters(beforeDoc, left, old, route.old, route.oldAt, emit),
    parameters(afterDoc, right, next, route.next, at, emit),
  );
  compareBody(ctx, old, next, at);
  compareResponses(ctx, old, next, at);
}

/** Evaluate whether consumers of beforeDoc can still use afterDoc. */
export function compare(beforeDoc, afterDoc) {
  validate(beforeDoc, "Baseline");
  validate(afterDoc, "Candidate");
  const changes = [],
    seen = new Set();
  let operation = "API";
  // A small document can reuse the same changed components at many sites.
  // Stop with an explicit error instead of presenting a partial report as a pass.
  let reportChars = 8_000_000;
  function emit(severity, code, path, message) {
    const finding = { severity, code, operation, path, message };
    const id = JSON.stringify(finding);
    if (!seen.has(id)) {
      reportChars -= id.length;
      if (changes.length >= 10_000 || reportChars < 0)
        throw new RangeError(
          "Comparison exceeds the report size limit. Compare smaller sets of paths.",
        );
      changes.push(finding);
      seen.add(id);
    }
  }
  const ctx = {
    beforeDoc,
    afterDoc,
    emit,
    schema(a, b, direction, base, context) {
      if (!Object.hasOwn(a, "schema") && !Object.hasOwn(b, "schema")) return;
      const annotate = (severity, code, path, message) =>
        emit(severity, code, path, context + " — " + message);
      compareSchema(a.schema ?? {}, b.schema ?? {}, {
        direction,
        path: base + "/schema",
        emit: context ? annotate : emit,
        beforeDoc,
        afterDoc,
      });
    },
    content(a, b, direction, base) {
      compareContent(ctx, a, b, direction, base);
    },
  };
  const paths = (doc) =>
    new Map(fields(doc.paths).map((path) => [template(path), path]));
  const prev = paths(beforeDoc),
    next = paths(afterDoc);
  for (const key of union(prev, next)) {
    operation = "API";
    const x = prev.get(key),
      y = next.get(key);
    const path = pointer("/paths", y ?? x);
    const left = x
      ? resolve(beforeDoc, beforeDoc.paths[x], pointer("/paths", x), emit)
      : {};
    const right = y ? resolve(afterDoc, afterDoc.paths[y], path, emit) : {};
    if (!left || !right) continue;
    if (x && y && x !== y)
      emit(
        "review",
        "path.renamed",
        path,
        "Route template changed from " +
          x +
          " to " +
          y +
          ". Check generated parameter names.",
      );
    for (const method of methods) {
      const a = left[method],
        b = right[method];
      if (a === undefined && b === undefined) continue;
      operation = method.toUpperCase() + " " + (b === undefined ? x : y);
      const at = pointer(path, method);
      if ((a !== undefined && !record(a)) || (b !== undefined && !record(b)))
        throw new TypeError("Expected an operation object at " + at + ".");
      for (const item of [a, b]) {
        if (
          item?.operationId !== undefined &&
          typeof item.operationId !== "string"
        )
          throw new TypeError("Expected a string at " + at + "/operationId.");
      }
      if (a === undefined)
        emit(
          "info",
          "operation.added",
          at,
          "Added operation " + operation + ".",
        );
      else if (b === undefined)
        emit(
          "breaking",
          "operation.removed",
          pointer("/paths", x, method),
          "Removed operation " + operation + ".",
        );
      else
        compareOperation(
          ctx,
          left,
          right,
          { old: x, next: y, oldAt: pointer("/paths", x, method) },
          at,
          a,
          b,
        );
    }
  }
  return changes;
}
