import { parseDocument, isAlias, visit } from "yaml";
import { compare } from "./compare.js";
import { witness } from "./witness.js";

export const maxBytes = 4 * 1024 * 1024;

export function parseSpec(input, label = "Document") {
  try {
    if (typeof input !== "string" || !input.trim())
      throw Error("Provide a JSON or YAML document.");
    if (
      input.length > maxBytes ||
      new TextEncoder().encode(input).length > maxBytes
    )
      throw Error("Limit each document to 4 MiB.");
    const doc = parseDocument(input, {
      prettyErrors: false,
      strict: true,
      uniqueKeys: true,
      version: "1.2",
      stringKeys: true,
    });
    const issue = doc.errors[0] || doc.warnings[0];
    if (issue) {
      const offset = issue.pos?.[0];
      const loc = Number.isInteger(offset)
        ? "Line " + input.slice(0, offset).split("\n").length + ": "
        : "";
      throw Error(loc + issue.message);
    }
    if (doc.directives.yaml.version !== "1.2")
      throw Error("Use YAML 1.2 or JSON.");
    let count = 0;
    visit(doc, (_key, node, path) => {
      if (++count > 160000 || path.length > 160)
        throw Error("Document exceeds the size or nesting limit.");
      if (isAlias(node))
        throw Error(
          "Expand YAML aliases before comparing. OpenAPI $ref pointers are supported.",
        );
      if (
        typeof node?.value === "number" &&
        (!Number.isFinite(node.value) ||
          (Number.isInteger(node.value) && !Number.isSafeInteger(node.value)))
      )
        throw Error(
          "Use a finite number within the safe integer range or quote it as a string.",
        );
    });
    const obj = doc.toJS({ maxAliasCount: 0 });
    if (!obj || Array.isArray(obj) || typeof obj !== "object")
      throw Error("Expected an OpenAPI object.");
    if (!/^3\.(?:0|1)\.\d+$/.test(obj.openapi))
      throw Error("Expected an OpenAPI 3.0.x or 3.1.x version.");
    if (
      typeof obj.info?.title !== "string" ||
      !obj.info.title.trim() ||
      typeof obj.info?.version !== "string" ||
      !obj.info.version.trim()
    )
      throw Error(
        "Set info.title and info.version to nonempty strings. Quote numeric versions.",
      );
    if (!obj.paths || typeof obj.paths !== "object" || Array.isArray(obj.paths))
      throw Error("A paths object is required for this comparison.");
    return obj;
  } catch (e) {
    throw Error(label + ": " + e.message);
  }
}

export function inspect(beforeText, afterText) {
  const left = parseSpec(beforeText, "Baseline"),
    right = parseSpec(afterText, "Candidate");
  const changes = compare(left, right);
  const summary = { breaking: 0, review: 0, info: 0 };
  const metadata = ({ info: { title, version } }) => ({ title, version });
  // Samples are illustrative and must never affect a finding or its severity.
  let attempts = 0,
    remaining = 500000;
  for (const change of changes) {
    summary[change.severity]++;
    if (change.severity !== "breaking" || attempts >= 100 || remaining <= 0)
      continue;
    attempts++;
    const sample = witness(left, right, change);
    if (sample) {
      remaining -= JSON.stringify(sample).length;
      if (remaining >= 0) change.witness = sample;
    }
  }
  const report = {
    before: metadata(left),
    after: metadata(right),
    summary,
    changes,
  };
  return { left, right, report };
}
export function analyze(beforeText, afterText) {
  return inspect(beforeText, afterText).report;
}
