import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatReport } from "../src/report.js";

const cli = fileURLToPath(new URL("../bin/rift.js", import.meta.url));
const route = { get: { responses: { 200: { description: "OK" } } } };
const spec = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Pet Store", version: "1.0.0" },
  paths: { "/pets": route, "/health": route },
});
const reduced = `openapi: 3.0.3
info: {title: Pet Store, version: 1.0.0}
paths:
  /health:
    get:
      responses:
        '200': {description: OK}
`;

test("CLI handles JSON and YAML, reports removals and gates CI", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "rift-cli-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "before.json"), spec);
  writeFileSync(join(cwd, "after.yaml"), reduced);
  const run = (expected, ...args) => {
    const out = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 15000,
    });
    if (out.error) throw out.error;
    assert.equal(out.status, expected, out.stderr || out.stdout);
    if (expected === 2) assert.ok(out.stderr);
    else assert.equal(out.stderr, "");
    return out.stdout;
  };
  const files = ["before.json", "after.yaml"];
  const withOptional = JSON.parse(spec);
  withOptional.paths["/pets"].get.parameters = [
    { name: "q", in: "query", schema: { type: "string" } },
  ];
  writeFileSync(join(cwd, "query.json"), JSON.stringify(withOptional));
  run(0, "query.json", "before.json");
  run(1, "query.json", "before.json", "--fail-on", "review");
  assert.match(run(0, "--help"), /--fail-on/);
  assert.match(run(0, "before.json", "before.json"), /No changes/);
  const result = JSON.parse(run(1, ...files, "--format", "json"));
  assert.ok(result.summary.breaking >= 1);
  assert.ok(result.changes.some((change) => change.operation === "GET /pets"));
  assert.match(run(0, ...files, "--fail-on", "never"), /GET \/pets/);
  assert.equal(
    run(
      1,
      ...files,
      "--fail-on",
      "review",
      "--format",
      "markdown",
      "--output",
      "out.md",
    ),
    "",
  );
  assert.match(
    readFileSync(join(cwd, "out.md"), "utf8"),
    /## Breaking changes/,
  );
  run(2, ...files, "--output", "./before.json");
  assert.equal(readFileSync(join(cwd, "before.json"), "utf8"), spec);
  run(2, ...files, "--format", "csv");
  run(2, "before.json", "missing.yaml", "--fail-on", "never");
});

test("report formats guard control characters and CI commands, JSON round trips", () => {
  const input =
    "x\r\n::warning::oops##[error]\x1b[2J\u202e\u2028```<img src=x>`";
  const report = {
    before: { title: input, version: "1" },
    after: { title: input, version: "2" },
    summary: { breaking: 0, review: 1, info: 0 },
    changes: [
      {
        severity: "review",
        message: input,
        operation: input,
        code: input,
        path: input,
      },
    ],
  };
  for (const format of ["text", "markdown", "json"]) {
    const output = formatReport(report, format);
    assert.doesNotMatch(output, /::|##\[|\r|\x1b|\u202e|\u2028/);
    assert.match(output, /warning/);
    if (format === "json") assert.deepEqual(JSON.parse(output), report);
    if (format === "markdown") assert.match(output, /`{4} x/);
  }
});

test("reports distinguish request and response examples and preserve JSON values", () => {
  const change = {
    operation: "POST /pets",
    code: "schema.enum",
    severity: "breaking",
    message: "Enum changed",
    path: "/paths/~1pets/post",
  };
  const tricky = "\n::error::oops##[warning]\x1b[2J\u202e```<img src=x>";
  const report = {
    before: { title: "Pets", version: "1" },
    after: { title: "Pets", version: "2" },
    summary: { breaking: 4, review: 0, info: 0 },
    changes: [
      { ...change, witness: { direction: "request", value: null } },
      { ...change, witness: { direction: "response", value: false } },
      {
        ...change,
        witness: { direction: "request", value: { tags: [0, tricky] } },
      },
      change,
    ],
  };
  const text = formatReport(report);
  const md = formatReport(report, "markdown");
  for (const output of [text, md]) {
    assert.equal(output.match(/Example /g)?.length, 3);
    assert.match(
      output,
      /Example request value accepted only by baseline: .*null/,
    );
    assert.match(
      output,
      /Example response value allowed only by candidate: .*false/,
    );
    assert.doesNotMatch(output, /::|##\[|\r|\x1b|\u202e/);
  }
  assert.match(md, /`{4} \{"tags":\[0,/);
  const compact = text
    .split("\n")
    .find((line) => line.includes('"tags"'))
    .split(": ")[1];
  assert.deepEqual(JSON.parse(compact), { tags: [0, tricky] });
  assert.deepEqual(JSON.parse(formatReport(report, "json")), report);
});
