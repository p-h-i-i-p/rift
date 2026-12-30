# Contributing to Rift

Start with a pair of small, fictional API documents. State which values an existing client sends or expects, and how that changes after the proposed update. Please remove credentials and private endpoints from examples.

## Where to work

| Path | Responsibility |
| --- | --- |
| `src/analyze.js` | Input checks, YAML parsing and report assembly |
| `src/compare.js` | Paths, operations, parameters, media and authentication |
| `src/schema.js` | Directional schema comparison and reference handling |
| `src/witness.js` | Bounded generation and independent checks of example values |
| `src/report.js` | Text, Markdown and JSON output |
| `web/` | Offline browser interface and comparison worker |
| `scripts/build.js` | Bundling into a standalone HTML document |
| `bin/rift.js` | Command line, file handling and exit codes |

## Pull requests

1. Run `npm ci`. Add a failing regression test in `test/`.
2. Test the reverse direction. Include an unchanged pair and a local reference where relevant.
3. Keep finding codes stable. Explain the impact in a single sentence. Choose review when a rule cannot establish direction.
4. Keep analysis deterministic. Never resolve external references, execute patterns from input or insert user-provided HTML.
5. Run `npm run check` and `npm run test:browser`. For action changes, run `node scripts/action-smoke.mjs`.
6. Regenerate the sample report with `node bin/rift.js examples/before.yaml examples/after.yaml --format markdown --fail-on never --output examples/report.md` if the expected output changed.

The CLI must work without development dependencies. Production code uses the YAML parser and platform APIs. Keep generated files in dist out of Git.

For a suspected vulnerability, use private vulnerability reporting on the repository when available. Avoid including confidential input files in public issues.
