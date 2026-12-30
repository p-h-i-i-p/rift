import { cpSync, mkdtempSync, rmSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
const {
  BASE_SPEC,
  NEW_SPEC,
  THRESHOLD,
  GITHUB_ACTION_PATH,
  GITHUB_STEP_SUMMARY,
} = process.env;
if (!BASE_SPEC || !NEW_SPEC || !GITHUB_ACTION_PATH || !GITHUB_STEP_SUMMARY)
  throw Error("Missing action inputs");
const dir = mkdtempSync(join(tmpdir(), "rift-action-"));
try {
  for (const name of ["src", "bin", "package.json", "package-lock.json"])
    cpSync(join(GITHUB_ACTION_PATH, name), join(dir, name), {
      recursive: true,
    });
  const install = spawnSync(
    "npm",
    ["ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund"],
    {
      cwd: dir,
      stdio: "inherit",
      shell: process.platform === "win32",
      timeout: 120000,
    },
  );
  if (install.status !== 0)
    throw Error("Unable to install locked dependencies");
  const result = spawnSync(
    process.execPath,
    [
      join(dir, "bin/rift.js"),
      "--format",
      "markdown",
      "--fail-on",
      THRESHOLD || "breaking",
      "--",
      BASE_SPEC,
      NEW_SPEC,
    ],
    {
      maxBuffer: 32000000,
      timeout: 60000,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  if (result.error) throw result.error;
  if ([0, 1].includes(result.status))
    appendFileSync(
      GITHUB_STEP_SUMMARY,
      result.stdout.length < 950000
        ? result.stdout
        : "Rift report too large for a job summary. Run locally for the full report.\n",
    );
  process.exitCode = result.status ?? 2;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
