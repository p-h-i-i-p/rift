import { inspect } from "../src/analyze.js";
let state;
function context(doc, change) {
  let value = doc;
  const parts = change.path
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  for (const key of parts) {
    let depth = 0;
    while (
      typeof value?.$ref === "string" &&
      value.$ref.startsWith("#/") &&
      !Object.hasOwn(value, key) &&
      depth++ < 30
    ) {
      try {
        value = decodeURIComponent(value.$ref.slice(2))
          .split("/")
          .reduce((v, k) => {
            const part = k.replace(/~1/g, "/").replace(/~0/g, "~");
            return v && Object.hasOwn(v, part) ? v[part] : undefined;
          }, doc);
      } catch {
        return "Reference unavailable";
      }
    }
    if (value == null || !Object.hasOwn(value, key))
      return "No value at this pointer";
    value = value[key];
  }
  let s = JSON.stringify(value, null, 2) ?? "Unavailable";
  return s.length > 2500 ? s.slice(0, 2500) + "\n… truncated" : s;
}
self.onmessage = ({ data }) => {
  try {
    if (data.inputs) {
      state = inspect(...data.inputs);
      self.postMessage({ report: state.report });
    } else {
      const change = state.report.changes[data.index];
      self.postMessage({
        index: data.index,
        values: [context(state.left, change), context(state.right, change)],
      });
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
