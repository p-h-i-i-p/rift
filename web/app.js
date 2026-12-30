import { formatReport, safeLine } from "../src/report.js";
const $ = (id) => document.getElementById(id);
const dialog = document.querySelector("dialog");
const icons = {
  arrow: "M4 12h16m-6-6 6 6-6 6",
  swap: "M7 20V4L3 8m14-4v16l4-4",
  reset: "M4 4v6h6M4 10a8.5 8.5 0 1 1 1 7",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  terminal: "M4 6l6 6-6 6m9 0h7",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  export: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  expand: "M8 8l4-4 4 4M8 16l4 4 4-4",
  close: "M5 5l14 14M5 19 19 5",
  right: "M9 6l6 6-6 6",
  upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
  edit: "M4 16L17 3l4 4-13 13-5 1zM14 6l4 4",
};
function el(type, text, cls) {
  const n = document.createElement(type);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "stroke-width": 1.8,
    "aria-hidden": true,
  }))
    svg.setAttribute(k, v);
  const p = document.createElementNS(svg.namespaceURI, "path");
  p.setAttribute("d", icons[name]);
  svg.append(p);
  return svg;
}
for (const n of document.querySelectorAll("[data-icon]"))
  n.prepend(icon(n.dataset.icon));
function button(text, fn, symbol, cls) {
  const b = el("button", text, cls);
  if (symbol) b.prepend(icon(symbol));
  b.onclick = fn;
  return b;
}
function modal(title, ...content) {
  $("dialogTitle").textContent = title;
  $("body").replaceChildren(...content);
  dialog.showModal();
}
dialog.onclick = (e) => {
  if (e.target === dialog) {
    let r = dialog.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      dialog.close();
  }
};
let timer;
function toast(text) {
  clearTimeout(timer);
  $("notice").hidden = false;
  $("notice").textContent = text;
  timer = setTimeout(() => ($("notice").hidden = true), 2400);
}
const defaults = () =>
  SAMPLE.map((text, i) => ({ text, name: i ? "after.yaml" : "before.yaml" }));
let files = defaults(),
  worker,
  report,
  timeout,
  filter = "all",
  expanded = false,
  limit = 100,
  dirty = false;
const labels = ["Baseline", "Candidate"],
  levels = {
    all: "All changes",
    breaking: "Breaking",
    review: "Review",
    info: "Info",
  };
const src = URL.createObjectURL(
  new Blob([WORKER_CODE], { type: "text/javascript" }),
);
function error(message) {
  $("error").hidden = !message;
  $("error").textContent = message || "";
}
function invalidate() {
  dirty = true;
  report = null;
  worker?.terminate();
  clearTimeout(timeout);
  $("run").disabled = false;
  $("export").disabled = true;
  $("tag").hidden = true;
  $("name").textContent = "Ready to compare";
  $("versions").replaceChildren();
  $("summary").replaceChildren();
  $("results").replaceChildren(
    el("div", "Compare the selected specs to see changes.", "empty"),
  );
  error("");
}
function setFile(i, name, text) {
  files[i] = { name, text };
  invalidate();
  slots();
}
async function loadFile(i, file) {
  if (!file) return;
  try {
    if (file.size > 4194304) throw Error("File exceeds 4 MiB.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    setFile(i, file.name, text);
  } catch (e) {
    error(labels[i] + ": " + e.message);
  }
}
function edit(i) {
  const area = el("textarea");
  area.value = files[i].text;
  area.spellcheck = false;
  area.setAttribute("aria-label", labels[i] + " source");
  const row = el("div", null, "row");
  row.append(
    button("Clear", () => {
      area.value = "";
      area.focus();
    }),
    button(
      "Use document",
      () => {
        if (area.value !== files[i].text)
          setFile(i, "Edited " + labels[i].toLowerCase(), area.value);
        dialog.close();
      },
      null,
      "positive",
    ),
  );
  modal(
    "Edit " + labels[i].toLowerCase(),
    el("p", "Paste OpenAPI 3.0 or 3.1 in YAML or JSON. Up to 4 MiB."),
    area,
    row,
  );
  area.focus();
}
function slots() {
  $("inputs").replaceChildren(
    ...files.map((f, i) => {
      const box = el("div", null, "slot"),
        row = el("div", null, "row"),
        file = el("input");
      file.type = "file";
      file.accept = ".yaml,.yml,.json";
      file.hidden = true;
      file.onchange = () => loadFile(i, file.files[0]);
      row.append(
        button("Load", () => file.click(), "upload"),
        button("Edit", () => edit(i), "edit"),
      );
      const filename = el("span", safeLine(f.name), "filename");
      filename.title = "Drop a spec here or click Load";
      box.append(el("div", labels[i], "meta"), filename, row, file);
      box.ondragover = (e) => {
        e.preventDefault();
        box.classList.add("drag");
      };
      box.ondragleave = () => box.classList.remove("drag");
      box.ondrop = (e) => {
        e.preventDefault();
        box.classList.remove("drag");
        loadFile(i, e.dataTransfer.files[0]);
      };
      return box;
    }),
  );
}
$("swap").onclick = () => {
  files.reverse();
  invalidate();
  slots();
};
$("example").onclick = () => {
  if (dirty && !confirm("Replace both documents with the example?")) return;
  dirty = false;
  files = defaults();
  slots();
  run();
};
function run() {
  const sample = !dirty;
  invalidate();
  dirty = !sample;
  $("name").textContent = "Comparing…";
  $("results").replaceChildren();
  $("run").disabled = true;
  function fail(msg) {
    worker?.terminate();
    clearTimeout(timeout);
    error(msg);
    $("name").textContent = "Check your documents";
    $("run").disabled = false;
    $("results").replaceChildren(
      el("div", "Fix the input and compare again.", "empty"),
    );
  }
  try {
    worker = new Worker(src);
  } catch {
    fail(
      "This browser blocked the comparison worker. Open the file in Chrome or Edge.",
    );
    return;
  }
  timeout = setTimeout(
    () => fail("Comparison exceeded 15 seconds. Try smaller documents."),
    15000,
  );
  worker.onerror = () =>
    fail(
      "Could not run the comparison worker. Try a smaller document or another browser.",
    );
  worker.onmessage = ({ data }) => {
    if (data.error) {
      fail(data.error);
      return;
    }
    if (data.values) {
      const box = $("diff" + data.index);
      if (box)
        for (let i = 0; i < 2; i++)
          box.querySelectorAll("pre")[i].textContent = data.values[i];
      return;
    }
    clearTimeout(timeout);
    report = data.report;
    $("run").disabled = false;
    $("export").disabled = false;
    $("name").textContent = safeLine(report.after.title);
    $("tag").hidden = !sample;
    $("versions").replaceChildren(
      el(
        "code",
        (report.before.title === report.after.title
          ? ""
          : safeLine(report.before.title) + " ") +
          safeLine(report.before.version),
      ),
      icon("arrow"),
      el("code", safeLine(report.after.version)),
    );
    filter = "all";
    $("search").value = "";
    expanded = false;
    limit = 100;
    draw();
    if (!sample && innerWidth <= 820)
      document.querySelector("main").scrollIntoView();
  };
  worker.postMessage({ inputs: files.map((f) => f.text) });
}
$("run").onclick = run;
function finding(change, index) {
  const d = el("details"),
    s = el("summary"),
    detail = el("div", null, "detail");
  const message = el("span", safeLine(change.message));
  if (change.witness) message.append(el("span", "{ } Example", "hint"));
  s.append(
    el("span", levels[change.severity], "badge " + change.severity),
    message,
    icon("right"),
  );
  const boxes = el("div", null, "diff");
  boxes.id = "diff" + index;
  for (const name of labels) {
    const part = el("div");
    part.append(el("small", name), el("pre", "Loading…"));
    boxes.append(part);
  }
  if (change.witness) {
    const request = change.witness.direction === "request";
    const demo = el("div", null, "demo"),
      json = JSON.stringify(change.witness.value, null, 2);
    const head = el("div", null, "row");
    head.append(
      el(
        "strong",
        request
          ? "Request value accepted only by baseline"
          : "Response value allowed only by candidate",
      ),
      button("Copy JSON", async () => {
        try {
          await navigator.clipboard.writeText(json);
          toast("Example copied");
        } catch {
          const range = document.createRange();
          range.selectNodeContents(demo.querySelector("pre"));
          const selection = getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          toast("Example selected. Use your copy shortcut.");
        }
      }),
    );
    demo.append(
      head,
      el("pre", json),
      el(
        "small",
        "Synthetic value checked against both supported schemas. Other HTTP requirements may apply.",
      ),
    );
    detail.append(demo);
  }
  detail.append(
    el("small", safeLine(change.code) + " · Pointer context"),
    el("code", safeLine(change.path) || "(root)"),
    boxes,
  );
  d.append(s, detail);
  d.ontoggle = () => {
    if (d.open && !d.dataset.loaded && d.isConnected) {
      d.dataset.loaded = "1";
      worker.postMessage({ index });
    }
  };
  d.open = expanded;
  return d;
}
function draw() {
  if (!report) return;
  $("summary").replaceChildren(
    ...Object.entries(levels).map(([key, label]) => {
      const b = button(
        null,
        () => {
          filter = key;
          limit = 100;
          draw();
          $("summary")
            .querySelector("[aria-pressed=true]")
            .focus({ preventScroll: true });
        },
        null,
        "card " + key,
      );
      b.setAttribute("aria-pressed", filter === key);
      b.append(
        el("span", label),
        el(
          "strong",
          key === "all" ? report.changes.length : report.summary[key],
        ),
      );
      return b;
    }),
  );
  const groups = new Map(),
    q = $("search").value.trim().toLowerCase();
  let count = 0;
  for (const level of ["breaking", "review", "info"]) {
    if (filter !== "all" && filter !== level) continue;
    report.changes.forEach((c, i) => {
      if (
        c.severity !== level ||
        (q && !Object.values(c).join(" ").toLowerCase().includes(q))
      )
        return;
      if (++count > limit) return;
      if (!groups.has(c.operation)) groups.set(c.operation, []);
      groups.get(c.operation).push([c, i]);
    });
  }
  const results = $("results");
  results.replaceChildren();
  for (const [operation, items] of groups) {
    const group = el("div", null, "group"),
      op = el("div", null, "op"),
      [method, ...rest] = operation.split(" ");
    op.append(
      el("span", method, "method " + method),
      el("span", safeLine(rest.join(" "))),
      el(
        "small",
        items.length + " " + (items.length === 1 ? "change" : "changes"),
      ),
    );
    group.append(op, ...items.map((args) => finding(...args)));
    results.append(group);
  }
  if (!count)
    results.append(
      el(
        "div",
        report.changes.length
          ? "No matches. Adjust your filter or search."
          : "No changes detected by the supported rules.",
        "empty",
      ),
    );
  if (count > limit)
    results.append(
      button("Show more (" + (count - limit) + " remaining)", () => {
        limit += 100;
        draw();
      }),
    );
  $("expand").disabled = !count;
  $("expand").replaceChildren(
    icon("expand"),
    expanded ? "Collapse all" : "Expand all",
  );
}
$("expand").onclick = () => {
  expanded = !expanded;
  draw();
};
$("search").oninput = () => {
  limit = 100;
  draw();
};
addEventListener("keydown", (e) => {
  if (!dialog.open && e.key === "/" && document.activeElement !== $("search")) {
    e.preventDefault();
    $("search").focus();
  }
});
$("export").onclick = () => {
  const row = el("div", null, "row");
  for (const [format, ext] of [
    ["markdown", "md"],
    ["json", "json"],
    ["text", "txt"],
  ]) {
    row.append(
      button(
        format === "json"
          ? "JSON"
          : format === "markdown"
            ? "Markdown"
            : "Plain text",
        () => {
          const link = el("a");
          link.href = URL.createObjectURL(
            new Blob([formatReport(report, format)], {
              type: "text/plain;charset=utf-8",
            }),
          );
          link.download = "rift-report." + ext;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 30000);
          dialog.close();
          toast("Report prepared");
        },
        "export",
      ),
    );
  }
  modal(
    "Export report",
    el(
      "p",
      "Includes all " +
        report.changes.length +
        " changes, even when filtered. Reports contain endpoint names, field names and change details. Check them before sharing.",
    ),
    row,
  );
};
$("guide").onclick = $("limits").onclick = () =>
  modal(
    "How Rift works",
    el(
      "p",
      "Load, drop or paste your current API into Baseline and the proposed API into Candidate. Press Compare specs. All work stays in this browser tab. Closing it discards both inputs.",
    ),
    el("h3", "What the labels mean"),
    el(
      "p",
      "Breaking means a client may send a request the server now rejects or receive an unexpected response. Review marks uncertain changes. Info covers additions and other lower-risk differences.",
    ),
    el("h3", "How to read a finding"),
    el(
      "p",
      "Expand a row for pointer context and, where possible, a synthetic example that passes one schema and fails the other. With inherited parameters, reordered arrays or renamed paths the same pointer may show a different item. Check the document before acting.",
    ),
    el("h3", "Coverage"),
    el(
      "p",
      "OpenAPI 3.0 and 3.1 paths, operations, parameters, media types, common schema constraints, responses and security requirements. Local references only. No external files, YAML aliases, callbacks, webhooks or complete JSON Schema reasoning. Validate your specs separately.",
    ),
  );
$("cli").onclick = () =>
  modal(
    "Run in CI",
    el(
      "p",
      "From the Rift source repository with Node.js 20 or later, install the locked dependencies and compare two files.",
    ),
    el(
      "pre",
      "npm ci\nnode bin/rift.js before.yaml after.yaml --format markdown --output changes.md",
    ),
    el(
      "p",
      "Exit 0 passes. Exit 1 signals a threshold violation. Exit 2 indicates input or execution errors. Use --fail-on review to include review findings, or --fail-on never for reports only.",
    ),
  );
slots();
run();
