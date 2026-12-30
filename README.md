# Rift

**Find the request that breaks your next API release.**

Rift compares two OpenAPI documents. It shows which operations changed, explains the effect on existing clients and, for supported schema changes, generates a small JSON value that passes one contract and fails the other.

Run it in a browser without a server, in a terminal, or on a pull request. All three use the same JavaScript engine.

## What a reviewer sees

Suppose a payments API stops accepting GBP. A plain diff shows an enum got shorter. Rift gives the reviewer a value to put in a regression test.

```text
POST /payments  ·  enum.narrowed
  Removed allowed values "GBP". Previously valid requests may be rejected.
  Example request value accepted only by baseline: {"amount":1,"currency":"GBP"}
```

For responses, the direction flips. Adding a new status can surprise a client with an exhaustive switch. The [sample report](examples/report.md) includes this response that the candidate permits and the baseline rejects.

```json
[{"id":"x","status":"refunded","receipt":"x"}]
```

These examples are checked locally against a supported subset of the schema. They represent a parameter or body value. Rift never sends a request to your service.

## Try it

Use Node.js 20 or later and npm in the repository root.

```sh
npm ci
npm run demo
npm run build
```

Open **dist/Rift.html** directly in Chrome or Edge. The HTML file includes the parser, comparison engine, styles, worker and sample data. You can move it to an offline machine.

1. Expand the change to the `limit` parameter. Try the generated value in a test.
2. Search for `enum.widened` to see the new response status.
3. Drop files on the Baseline and Candidate panels, or use Edit to paste JSON or YAML.
4. Select Compare specs. Choose a severity to filter results. Export report includes every finding.

The [baseline](examples/before.yaml) and [candidate](examples/after.yaml) produce **6 breaking changes, 2 review items, 2 informational changes and 5 checked examples**. The sample is fictional.

## CLI

```sh
node bin/rift.js examples/before.yaml examples/after.yaml --fail-on never
node bin/rift.js old.json new.yaml --format markdown --output changes.md
node bin/rift.js old.yaml new.yaml --format json --fail-on review
```

| Option | Behavior |
| --- | --- |
| `--format text\|markdown\|json` | Defaults to text. JSON includes optional `witness.direction` and `witness.value` fields. |
| `--output file` | Writes or replaces a report file. Defaults to standard output. |
| `--fail-on breaking` | Default. Fail if any breaking change is detected. |
| `--fail-on review` | Fail on either review or breaking findings. |
| `--fail-on never` | Report only. Input and execution errors still fail. |

Exit codes are 0 for a pass, 1 for a threshold violation and 2 for an error. The report is emitted before the threshold decision.

## Pull request checks

The repository includes a [composite action](action.yml). After publishing your copy, replace `OWNER/REPO@COMMIT_SHA` with its repository and a trusted full commit SHA. This example compares the base and proposed versions of a tracked file on a Linux runner. It needs Node.js, npm and registry access for the locked YAML dependency.

```yaml
name: Review API
on: pull_request
permissions:
  contents: read
jobs:
  compatibility:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
          ref: ${{ github.event.pull_request.head.sha }}
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Read the baseline
        env:
          BASE: ${{ github.event.pull_request.base.sha }}
        run: git show "$BASE:openapi.yaml" > "$RUNNER_TEMP/baseline.yaml"
      - uses: OWNER/REPO@COMMIT_SHA
        with:
          before: ${{ runner.temp }}/baseline.yaml
          after: openapi.yaml
          fail-on: breaking
```

The action writes Markdown to the job summary. Check that endpoint names, field names and example values can be shared with everyone who can read the workflow. For a private review, use the offline file or CLI.

## JavaScript

```js
import { analyze } from "./src/analyze.js";
import { readFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const report = analyze(read("examples/before.yaml"), read("examples/after.yaml"));
console.log(report.summary);
for (const finding of report.changes) {
  if (finding.witness) console.log(finding.operation, finding.witness.value);
}
```

## Scope

Rift checks directionally. Existing request values should still be accepted. New responses should stay within the old guarantees.

| Area | Examples of checks |
| --- | --- |
| Routes | Operations added or removed, route template and operation ID changes |
| Inputs | Required parameters, inherited overrides, request bodies and media types |
| Outputs | Response codes, media types, response headers and required fields |
| Schemas | Local references, types, nullability, enums, bounds, arrays, object properties, read and write visibility |
| Authentication | Required credentials, alternatives, locations and scopes |

**Breaking** indicates a potential client incompatibility. **Review** marks an uncertain impact or a decision for a human. **Info** covers changes such as a new operation. A clean report only means the enabled rules found no differences.

### Limits

- Use a single UTF-8 JSON or YAML 1.2 file per side, up to 4 MiB each. Specify OpenAPI 3.0.x or 3.1.x, a paths object, a title and a quoted string version. Expand YAML aliases and bundle external references first.
- Rift performs structural checks. Validate your specs separately. Callbacks, webhooks, links, servers, complete OAuth semantics and full JSON Schema equivalence are outside scope. Changed compositions may need manual review.
- Examples use a stricter subset with small, bounded synthetic values. The engine tries the first 100 breaking findings. It skips unsupported or ambiguous cases. An absent example says nothing about safety.
- The browser shows context at the same JSON pointer on each side. Reordered parameters, overrides or renamed paths may require checking the source. The browser worker times out after 15 seconds. The CLI and action have separate runtime limits.
- No telemetry, remote reference fetching, cloud processing or persistent browser storage. Reports can still contain data from the inputs. Review them before sharing.

## Development

```sh
npm run check
npm run test:browser
node scripts/action-smoke.mjs
```

The browser test requires a local Chrome installation. Set `CHROME_CHANNEL=msedge` to use Edge. The action smoke test runs the comparison script with local inputs and installs production dependencies in a temporary directory.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the project layout and testing guide. Rift is MIT licensed. The bundled YAML parser retains its own license notice.
