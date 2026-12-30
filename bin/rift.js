#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { analyze, maxBytes } from "../src/analyze.js";
import { formatReport, safeLine } from "../src/report.js";

const help = `Rift · OpenAPI compatibility

Usage: rift before.yaml after.yaml [options]

Compare two local OpenAPI files (YAML or JSON) in that order.

  --format text|json|markdown    Report format (default text)
  --output file                  Write the report to a file instead of stdout
  --fail-on breaking|review|never
                                 Fail for breaking changes (default), for
                                 review or breaking changes, or for neither
  -h, --help                     Show this help

Exit codes: 0 passed, 1 change threshold reached, 2 invalid arguments or input/output error
`;

async function checkDestination(file, inputs) {
  if (inputs.some((input) => resolve(input) === resolve(file)))
    throw new Error("Output would overwrite an input file");
  let destination;
  try {
    destination = await stat(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (!destination.isFile()) throw new Error("Output must be a regular file");
  for (const input of inputs) {
    const source = await stat(input, { bigint: true });
    if (destination.dev === source.dev && destination.ino === source.ino) {
      throw new Error("Output would overwrite an input file");
    }
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      output: { type: "string" },
      format: { type: "string", default: "text" },
      "fail-on": { type: "string", default: "breaking" },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return 0;
  }
  const { format, output, "fail-on": threshold } = values;
  if (positionals.length !== 2)
    throw new Error("Expected two inputs. Run rift --help for usage.");
  if (!["text", "json", "markdown"].includes(format))
    throw new Error("--format accepts text, json or markdown");
  if (!["breaking", "review", "never"].includes(threshold))
    throw new Error("--fail-on accepts breaking, review or never");
  if (output === "") throw new Error("--output requires a file path");
  if (output) await checkDestination(output, positionals);
  const sources = await Promise.all(
    positionals.map(async (file) => {
      const input = await stat(file);
      if (!input.isFile()) throw new Error("Expected a regular file: " + file);
      if (input.size > maxBytes) throw new Error("File exceeds 4 MiB: " + file);
      return new TextDecoder("utf-8", { fatal: true }).decode(
        await readFile(file),
      );
    }),
  );
  const report = await analyze(...sources);
  const result = formatReport(report, format);
  if (output) await writeFile(output, result, "utf8");
  else process.stdout.write(result);
  const { breaking, review } = report.summary;
  return threshold !== "never" &&
    (breaking > 0 || (threshold === "review" && review > 0))
    ? 1
    : 0;
}

process.stdout.on("error", (error) => {
  if (error.code !== "EPIPE") process.exitCode = 2;
});
try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write("rift: " + safeLine(error.message ?? error) + "\n");
  process.exitCode = 2;
}
