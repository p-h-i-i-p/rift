// Shared by the CLI and browser. Keep untrusted values on a single physical
// line. Also neutralize the legacy GitHub Actions marker anywhere in a line.
const hidden =
  /[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu;
const escapeChar = (ch) =>
  "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");

export function safeLine(value) {
  return String(value ?? "")
    .replace(hidden, escapeChar)
    .replace(/##\[/g, "#\\u0023[")
    .replace(/::/g, ":\\u003a");
}

// Use a longer delimiter than any run of backticks in the value. Padding
// avoids coalescing delimiters with backticks at either end of the span.
function inline(value) {
  const s = safeLine(value);
  let width = 1;
  for (const match of s.matchAll(/`+/g))
    width = Math.max(width, match[0].length + 1);
  const fence = "`".repeat(width);
  return fence + " " + s + " " + fence;
}

function exampleLabel(witness) {
  if (!witness || !Object.hasOwn(witness, "value")) return null;
  if (witness.direction === "request")
    return "Example request value accepted only by baseline";
  if (witness.direction === "response")
    return "Example response value allowed only by candidate";
  return null;
}

export function formatReport(report, format = "text") {
  if (format === "json") {
    // Escape within JSON without changing the values a parser receives.
    return (
      JSON.stringify(report, null, 2)
        .replace(
          /[\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu,
          escapeChar,
        )
        .replace(/##\[/g, "#\\u0023[")
        .replace(/::/g, ":\\u003a") + "\n"
    );
  }
  if (format !== "text" && format !== "markdown")
    throw new Error("Unsupported report format");
  const md = format === "markdown";
  const field = md ? inline : safeLine;
  const api = ({ title, version }) =>
    field([title, version].filter(Boolean).join(" ") || "Untitled API");
  const { before, after, summary, changes } = report;
  const lines = [
    md ? "# Rift · OpenAPI compatibility" : "RIFT  /  OpenAPI compatibility",
    "",
    api(before) + " → " + api(after),
    "",
    (md ? "**" : "") +
      safeLine(summary.breaking) +
      " breaking  ·  " +
      safeLine(summary.review) +
      " review  ·  " +
      safeLine(summary.info) +
      " info" +
      (md ? "**" : ""),
  ];
  if (!changes.length) lines.push("", "No changes detected.");
  for (const [severity, heading] of [
    ["breaking", "Breaking changes"],
    ["review", "Needs review"],
    ["info", "Information"],
  ]) {
    const entries = changes.filter((change) => change.severity === severity);
    if (!entries.length) continue;
    lines.push("", md ? "## " + heading : heading.toUpperCase());
    for (const { operation, code, path, message, witness } of entries) {
      const example = severity === "breaking" && exampleLabel(witness);
      lines.push(
        "",
        (md ? "- " : "  ") +
          field(operation) +
          "  ·  " +
          field(code) +
          (md ? "  " : ""),
        (md ? "  " : "    ") + field(message) + (md ? "  " : ""),
        (md ? "  " : "    ") +
          field(path || "(document root)") +
          (md && example ? "  " : ""),
      );
      if (example) {
        lines.push(
          (md ? "  " : "    ") +
            example +
            ": " +
            field(JSON.stringify(witness.value)),
        );
      }
    }
  }
  return lines.join("\n") + "\n";
}
