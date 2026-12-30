// Exercise the composite action's actual shell step with local paths and a temporary summary.
import { parse } from "yaml";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const step = parse(readFileSync("action.yml", "utf8")).runs.steps[0];
assert.equal(step.run, 'node "$GITHUB_ACTION_PATH/scripts/action.mjs"');
for (const [threshold, expected] of [
  ["breaking", 1],
  ["never", 0],
]) {
  const summary = "dist/action-summary.md";
  writeFileSync(summary, "");
  const result = spawnSync(process.execPath, ["scripts/action.mjs"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 90000,
    env: {
      ...process.env,
      BASE_SPEC: "examples/before.yaml",
      NEW_SPEC: "examples/after.yaml",
      GITHUB_ACTION_PATH: ".",
      THRESHOLD: threshold,
      GITHUB_STEP_SUMMARY: summary,
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stderr + result.stdout);
  assert.match(readFileSync(summary, "utf8"), /6 breaking/);
  console.log("Composite action passed with " + threshold + " threshold");
}
