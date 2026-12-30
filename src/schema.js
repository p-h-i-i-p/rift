// Contract compatibility checks for the common OpenAPI 3.0 / 3.1 schema subset.
// Requests must accept old inputs. Responses must remain within old guarantees.
const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const object = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const child = (p, k) => p + "/" + k.replaceAll("~", "~0").replaceAll("/", "~1");
const annotation = new Set([
  "description",
  "title",
  "example",
  "examples",
  "deprecated",
  "default",
  "$comment",
  "externalDocs",
  "xml",
]);
const conjuncts = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "discriminator",
  "dependentRequired",
  "dependentSchemas",
  "patternProperties",
  "propertyNames",
  "unevaluatedProperties",
  "contains",
  "minContains",
  "maxContains",
  "prefixItems",
  "unevaluatedItems",
  "$dynamicRef",
  "$recursiveRef",
  "contentSchema",
]);
const primitives = ["integer", "fraction", "string", "boolean", "object", "array", "null"];
const validTypes = new Set(["number", "integer", "string", "boolean", "object", "array", "null"]);
const positiveSizes = [
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
];
const OPEN = Object.freeze({});
const finite = (s) => own(s, "const") || Array.isArray(s.enum);
function kind(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "fraction";
  return typeof value;
}
const quoted = (s) => JSON.stringify(s.length > 70 ? s.slice(0, 67) + "..." : s);
const unique = (a, b) => new Set([...a, ...b]);

function types(s, legacy) {
  const result = new Set(
    s.type === undefined ? primitives : Array.isArray(s.type) ? s.type : [s.type],
  );
  if (result.delete("number")) {
    result.add("integer");
    result.add("fraction");
  }
  if (legacy && s.nullable === true && s.type !== undefined) result.add("null");
  return result;
}

function bound(s, min) {
  const key = min ? "minimum" : "maximum";
  const ex = min ? "exclusiveMinimum" : "exclusiveMaximum";
  const v = Number.isFinite(s[key]) ? s[key] : min ? -Infinity : Infinity;
  if (Number.isFinite(s[ex]) && (min ? s[ex] >= v : s[ex] <= v))
    return { v: s[ex], exclusive: true, key: ex };
  return { v, exclusive: s[ex] === true, key: s[ex] === true ? ex : key };
}

export function compareSchema(before, after, { direction, path = "", emit, beforeDoc, afterDoc }) {
  if (direction !== "request" && direction !== "response")
    throw new TypeError("Invalid schema direction");
  const request = direction === "request";
  const legacy = (doc) => typeof doc?.openapi !== "string" || !doc.openapi.startsWith("3.1");
  const active = new Map(),
    reported = new Set();
  const limit = Symbol("schema budget");
  let remaining = 50000,
    bytes = 3000000,
    reports = 0;
  function cost(n = 1, length = 0) {
    if ((remaining -= n) < 0 || (bytes -= length) < 0) throw limit;
  }
  function note(level, code, p, text) {
    if (p.length > 8192) throw limit;
    const id = code + ":" + p;
    if (reported.has(id)) return;
    if (++reports > 500) throw limit;
    reported.add(id);
    emit(level, code, p, text);
  }
  function change(narrow, code, p, text) {
    const breaking = narrow === request;
    const impact = request
      ? narrow
        ? "Previously valid requests may be rejected."
        : "More request values are accepted."
      : narrow
        ? "Returned values are more constrained."
        : "Clients may receive values outside the old contract.";
    note(breaking ? "breaking" : "info", code, p, text + " " + impact);
  }
  // Fragment decoding comes before JSON Pointer unescaping. Never walk prototypes.
  function lookup(doc, ref) {
    if (typeof ref !== "string" || !ref.startsWith("#")) return undefined;
    if (ref.length > 8192) throw limit;
    cost(1, ref.length);
    let pointer;
    try {
      pointer = decodeURIComponent(ref.slice(1));
    } catch {
      return undefined;
    }
    if (pointer && !pointer.startsWith("/")) return undefined;
    let node = doc;
    for (const token of pointer.split("/").slice(1)) {
      cost();
      if (/~(?![01])/.test(token)) return undefined;
      const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
      if (Array.isArray(node) && !/^(0|[1-9][0-9]*)$/.test(key)) return undefined;
      if (!own(node, key) || (!object(node) && !Array.isArray(node))) return undefined;
      node = node[key];
    }
    return node;
  }
  function malformed(s) {
    if (!object(s)) return false;
    if (s.type !== undefined) {
      const ts = Array.isArray(s.type) ? s.type : [s.type];
      cost(ts.length);
      if (!ts.length || ts.some((k) => !validTypes.has(k))) return true;
    }
    if (s.required !== undefined) {
      if (!Array.isArray(s.required)) return true;
      cost(s.required.length);
      if (s.required.some((k) => typeof k !== "string")) return true;
    }
    return (
      (s.properties !== undefined && !object(s.properties)) ||
      (s.enum !== undefined && !Array.isArray(s.enum)) ||
      (s.additionalProperties !== undefined &&
        !object(s.additionalProperties) &&
        typeof s.additionalProperties !== "boolean") ||
      positiveSizes.some((k) => own(s, k) && (!Number.isInteger(s[k]) || s[k] < 0)) ||
      ["minimum", "maximum"].some((k) => own(s, k) && !Number.isFinite(s[k])) ||
      ["exclusiveMinimum", "exclusiveMaximum"].some(
        (k) => own(s, k) && !Number.isFinite(s[k]) && typeof s[k] !== "boolean",
      ) ||
      (s.multipleOf !== undefined && (!Number.isFinite(s.multipleOf) || s.multipleOf <= 0))
    );
  }
  function resolve(s, doc, p) {
    const visited = new Set();
    let flags;
    while (object(s) && own(s, "$ref")) {
      cost();
      if (visited.has(s)) {
        s = undefined;
        break;
      }
      visited.add(s);
      if (!legacy(doc)) {
        const keys = Object.keys(s);
        cost(keys.length);
        for (const k of keys) {
          if (k === "$ref" || annotation.has(k) || k.startsWith("x-")) continue;
          if (k === "readOnly" || k === "writeOnly") {
            flags ??= {};
            flags[k] = flags[k] || s[k] === true;
          } else {
            note(
              "review",
              "ref.siblings",
              child(p, "$ref"),
              "A reference has sibling constraints. Check their combined effect manually.",
            );
            return null;
          }
        }
      }
      s = lookup(doc, s.$ref);
    }
    if (!(object(s) || typeof s === "boolean")) {
      note(
        "review",
        "ref.unresolved",
        child(p, "$ref"),
        "A schema or reference could not be resolved safely. Only local JSON Pointer references are followed.",
      );
      return null;
    }
    if (malformed(s)) {
      note(
        "review",
        "schema.invalid",
        p,
        "A schema keyword has an invalid value. Check the schema before relying on this comparison.",
      );
      return null;
    }
    return { s, flags };
  }
  // Compare structures without JSON.stringify on an unbounded subtree.
  // In composition keywords, also follow references to changed definitions.
  function equal(a, b, follow = false, depth = 0, seen = new Map()) {
    cost();
    if (depth > 80) throw limit;
    if (a === b && (!follow || typeof a !== "object" || !a)) return true;
    if (
      !a ||
      !b ||
      typeof a !== "object" ||
      typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)
    )
      return false;
    if (seen.get(a) === b) return true;
    seen.set(a, b);
    const keys = Object.keys(a),
      other = Object.keys(b);
    cost(keys.length + other.length);
    if (keys.length !== other.length) return false;
    if (follow && (own(a, "$ref") || own(b, "$ref"))) {
      const x = lookup(beforeDoc, a.$ref),
        y = lookup(afterDoc, b.$ref);
      if (x === undefined || y === undefined || !equal(x, y, true, depth + 1, seen)) return false;
    }
    for (const k of keys) {
      if (!own(b, k) || !equal(a[k], b[k], follow, depth + 1, seen)) return false;
    }
    return true;
  }
  function values(s, allowed) {
    const vals = own(s, "const") ? [s.const] : s.enum;
    if (!Array.isArray(vals)) {
      if ([...allowed].every((k) => k === "boolean" || k === "null"))
        return [true, false, null].filter((v) => allowed.has(kind(v)));
      return undefined;
    }
    cost(vals.length);
    return vals.filter(
      (v) =>
        allowed.has(kind(v)) &&
        (!own(s, "const") || !Array.isArray(s.enum) || s.enum.some((u) => equal(v, u))),
    );
  }
  function enums(a, b, A, B, p) {
    if (!finite(a) && !finite(b)) return;
    const old = values(a, A),
      next = values(b, B);
    if (!old && !next) return;
    const loc = child(p, own(a, "const") || own(b, "const") ? "const" : "enum");
    function difference(xs, ys) {
      if (!ys) return false;
      if (!xs) return true;
      const primitives = new Set(),
        objects = [];
      for (const v of ys) v !== null && typeof v === "object" ? objects.push(v) : primitives.add(v);
      return xs.some((v) =>
        v !== null && typeof v === "object"
          ? !objects.some((u) => equal(u, v))
          : !primitives.has(v),
      );
    }
    function summary(xs, ys) {
      if (!xs) return "";
      const other = new Set(ys);
      const removed = xs.filter((x) => !other.has(x));
      if (!removed.length || removed.some((v) => v !== null && typeof v === "object")) return "";
      return (
        " " +
        removed
          .slice(0, 4)
          .map((x) => (typeof x === "string" ? quoted(x) : String(x)))
          .join(", ") +
        (removed.length > 4 ? " ..." : "")
      );
    }
    if (difference(old, next))
      change(
        true,
        "enum.narrowed",
        loc,
        old
          ? "Removed allowed values" + summary(old, next) + "."
          : "The allowed values were restricted.",
      );
    if (difference(next, old))
      change(
        false,
        "enum.widened",
        loc,
        next
          ? "Added allowed values" + summary(next, old) + "."
          : "The value restriction was removed.",
      );
  }
  function compareTypes(a, b, A, B, p) {
    for (const narrow of [true, false]) {
      const [from, to] = narrow ? [A, B] : [B, A];
      const lost = [...from].filter((k) => !to.has(k) && k !== "null");
      if (lost.length) {
        const label = lost.map((k) =>
          k === "fraction" ? (lost.includes("integer") ? "number" : "non-integer number") : k,
        );
        if (lost.includes("fraction") && lost.includes("integer"))
          label.splice(label.indexOf("integer"), 1);
        change(
          narrow,
          narrow ? "type.narrowed" : "type.widened",
          child(p, "type"),
          (narrow ? "No longer permits " : "Now permits ") +
            label.map((x) => quoted(String(x))).join(", ") +
            ".",
        );
      }
      if (from.has("null") && !to.has("null") && !lost.length) {
        const loc = child(p, own(a, "nullable") || own(b, "nullable") ? "nullable" : "type");
        change(
          narrow,
          narrow ? "nullable.removed" : "nullable.added",
          loc,
          narrow ? "Null is no longer allowed." : "Null is now allowed.",
        );
      }
    }
  }

  function constraints(a, b, has, p) {
    if (has("integer") || has("fraction")) {
      for (const min of [true, false]) {
        const old = bound(a, min),
          next = bound(b, min);
        if (!has("fraction")) {
          // On integer schemas x < 6 and x <= 5 are the same bound.
          const integerEdge = (edge) =>
            min
              ? edge.exclusive
                ? Math.floor(edge.v) + 1
                : Math.ceil(edge.v)
              : edge.exclusive
                ? Math.ceil(edge.v) - 1
                : Math.floor(edge.v);
          if (integerEdge(old) === integerEdge(next)) continue;
        }
        if (old.v === next.v && old.exclusive === next.exclusive) continue;
        const narrow = old.v === next.v ? next.exclusive : min ? next.v > old.v : next.v < old.v;
        const key = Number.isFinite(next.v) ? next.key : old.key;
        const label = min ? "lower" : "upper";
        change(
          narrow,
          key + ".changed",
          child(p, key),
          Number.isFinite(next.v)
            ? "The " +
                label +
                " bound is now " +
                next.v +
                (next.exclusive ? " (exclusive)." : " (inclusive).")
            : "The " + label + " bound was removed.",
        );
      }
      const x = a.multipleOf,
        y = b.multipleOf;
      if (x !== y) {
        const loc = child(p, "multipleOf");
        if (x == null || y == null || Number.isInteger(x / y) || Number.isInteger(y / x))
          change(
            x == null || (y != null && y > x),
            "multipleOf.changed",
            loc,
            "The required numeric increment changed.",
          );
        else
          note(
            "review",
            "multipleOf.changed",
            loc,
            "A different numeric increment may exclude previously allowed values.",
          );
      }
    }
    for (const [type, name] of [
      ["string", "Length"],
      ["array", "Items"],
      ["object", "Properties"],
    ]) {
      if (!has(type)) continue;
      for (const prefix of ["min", "max"]) {
        const k = prefix + name,
          min = prefix === "min",
          fallback = min ? 0 : Infinity;
        const x = a[k] ?? fallback,
          y = b[k] ?? fallback;
        if (x !== y)
          change(
            min ? y > x : y < x,
            k + ".changed",
            child(p, k),
            Number.isFinite(y)
              ? k + " changed " + (Number.isFinite(x) ? "from " + x + " " : "") + "to " + y + "."
              : k + " was removed.",
          );
      }
    }
    if (has("array") && !!a.uniqueItems !== !!b.uniqueItems)
      change(
        !!b.uniqueItems,
        "uniqueItems.changed",
        child(p, "uniqueItems"),
        b.uniqueItems ? "Array items must be distinct." : "Duplicate array items are allowed.",
      );
    if (has("string") && a.pattern !== b.pattern) {
      const loc = child(p, "pattern");
      if (a.pattern == null || b.pattern == null)
        change(
          b.pattern != null,
          "pattern.changed",
          loc,
          b.pattern != null
            ? "A string pattern is now required."
            : "The string pattern was removed.",
        );
      else
        note(
          "review",
          "pattern.changed",
          loc,
          "The string pattern changed. Verify the two accepted languages manually.",
        );
    }
    if (a.format !== b.format)
      note(
        "review",
        "format.changed",
        child(p, "format"),
        "The data format changed. Validators and generated clients may interpret the value differently.",
      );
  }

  function properties(a, b, p, depth) {
    const left = object(a.properties) ? a.properties : {},
      right = object(b.properties) ? b.properties : {};
    const oldKeys = Object.keys(left),
      newKeys = Object.keys(right);
    const ra = Array.isArray(a.required) ? a.required : [],
      rb = Array.isArray(b.required) ? b.required : [];
    cost(oldKeys.length + newKeys.length + ra.length + rb.length);
    const A = new Set(ra),
      B = new Set(rb);
    const extraA = a.additionalProperties ?? true,
      extraB = b.additionalProperties ?? true;
    const flag = request ? "readOnly" : "writeOnly";
    const hidden = (r) => !!r && (r.flags?.[flag] === true || r.s?.[flag] === true);
    for (const k of unique([...oldKeys, ...ra], [...newKeys, ...rb])) {
      if (typeof k !== "string") continue;
      cost(1, k.length);
      const loc = child(child(p, "properties"), k);
      const x = own(left, k) ? resolve(left[k], beforeDoc, loc) : undefined;
      const y = own(right, k) ? resolve(right[k], afterDoc, loc) : undefined;
      if (x === null || y === null) continue;
      const hx = hidden(x),
        hy = hidden(y);
      if (hx && hy) continue;
      const oldReq = A.has(k) && !hx,
        nextReq = B.has(k) && !hy;
      const name = "Property " + quoted(k);
      const losingInput = request && !hx && hy && !!x;
      if (oldReq !== nextReq && !losingInput) {
        change(
          nextReq,
          nextReq ? "required.added" : "required.removed",
          loc,
          name + (nextReq ? " is now required." : " is no longer guaranteed."),
        );
      }
      if (x && y && !hx && !hy) {
        walk(x.s, y.s, loc, depth + 1);
      } else if (x && y) {
        if (oldReq === nextReq || losingInput)
          note(
            hy ? (request ? "breaking" : "review") : "info",
            flag + ".changed",
            child(loc, flag),
            name +
              (hy ? " is no longer available in this " : " is now available in this ") +
              direction +
              ".",
          );
      } else if (x && !hx) {
        if (extraB === false && x.s !== false) {
          if (request || !oldReq)
            note(
              request ? "breaking" : "review",
              "property.removed",
              loc,
              name + " was removed and additional properties are forbidden.",
            );
        } else {
          if (oldReq === nextReq)
            note(
              "review",
              "property.removed",
              loc,
              name + " is no longer declared. Check clients that rely on its meaning.",
            );
          if (object(extraB)) walk(x.s, extraB, loc, depth + 1);
        }
      } else if (y && !hy) {
        if (extraA === false && y.s !== false && !request)
          note(
            "breaking",
            "property.added",
            loc,
            name + " may now appear in responses that previously prohibited extra fields.",
          );
        else if (oldReq === nextReq)
          note("info", "property.added", loc, name + " was added to the " + direction + " schema.");
        if (object(extraA)) walk(extraA, y.s, loc, depth + 1);
      }
    }
    if (extraA !== extraB || object(extraA)) {
      const loc = child(p, "additionalProperties");
      if ((extraA === false || extraB === false) && extraA !== extraB)
        change(
          extraB === false,
          "additionalProperties.changed",
          loc,
          extraB === false
            ? "Undeclared properties are forbidden."
            : "Undeclared properties are now allowed.",
        );
      else walk(extraA, extraB, loc, depth + 1);
    }
  }

  function walk(left, right, p, depth) {
    cost();
    if (depth > 80 || p.length > 8192) throw limit;
    const x = resolve(left, beforeDoc, p),
      y = resolve(right, afterDoc, p);
    if (!x || !y) return;
    const a = x.s === true ? OPEN : x.s,
      b = y.s === true ? OPEN : y.s;
    if (a === false || b === false) {
      if (a !== b)
        change(
          b === false,
          "schema.allowed",
          p,
          b === false ? "No values are now permitted." : "The schema no longer forbids all values.",
        );
      return;
    }
    const pairs = active.get(a) ?? new Set();
    if (pairs.has(b)) return;
    active.set(a, pairs);
    pairs.add(b);
    try {
      for (const k of conjuncts) {
        if ((own(a, k) || own(b, k)) && !equal(a[k], b[k], true))
          note(
            "review",
            "composition.changed",
            child(p, k),
            k + " changed. Check how the combined schema constrains " + direction + " values.",
          );
      }
      const A = types(a, legacy(beforeDoc)),
        B = types(b, legacy(afterDoc));
      const has = (k) => A.has(k) && B.has(k);
      // When both domains are enumerated, compare only surviving values.
      // This avoids reporting a redundant type annotation as a contract change.
      if (!finite(a) || !finite(b)) {
        const domain = (s, allowed) =>
          finite(s) ? new Set(values(s, allowed).map(kind)) : allowed;
        compareTypes(a, b, domain(a, A), domain(b, B), p);
      }
      enums(a, b, A, B, p);
      constraints(a, b, has, p);
      if (has("array") && (own(a, "items") || own(b, "items")))
        walk(a.items ?? true, b.items ?? true, child(p, "items"), depth + 1);
      if (has("object")) properties(a, b, p, depth);
    } finally {
      pairs.delete(b);
      if (!pairs.size) active.delete(a);
    }
  }
  try {
    walk(before, after, path, 0);
  } catch (e) {
    if (e !== limit) throw e;
    emit(
      "review",
      "schema.limit",
      path,
      "This schema exceeds the comparison safety limit. Check the unvisited portions manually.",
    );
  }
}
