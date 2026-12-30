import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { analyze } from "../src/analyze.js";
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || "chrome",
  headless: true,
});
try {
  const p = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const errors = [];
  p.on("pageerror", (e) => {
    console.log(e);
    errors.push(e.message);
  });
  p.on("console", (m) => {
    if (m.type() === "error") console.log(m.text());
  });
  p.on("request", (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url());
  });
  p.setDefaultTimeout(6000);
  await p.goto(new URL("../dist/Rift.html", import.meta.url).href);
  await p.waitForSelector(".card.breaking strong");
  const shot = async (name) => {
    if (process.env.RIFT_SCREENSHOTS)
      await p.screenshot({ path: "dist/" + name + ".png" });
  };
  await shot("preview");
  assert.equal(await p.locator(".hint").count(), 5);
  assert.equal(await p.locator(".card.breaking strong").innerText(), "6");
  await p.click(".card.review");
  assert.equal(await p.locator("details").count(), 2);
  await p.click(".card.all");
  await p.fill("#search", "enum.widened");
  await p.click("summary");
  await p.waitForSelector('.diff pre:has-text("refunded")');
  assert.equal(
    JSON.parse(await p.innerText(".demo pre"))[0].status,
    "refunded",
  );
  await shot("details");
  await p.click("#export");
  let [download] = await Promise.all([
    p.waitForEvent("download"),
    p.getByText("JSON", { exact: true }).click(),
  ]);
  let texts = await Promise.all(
    ["before", "after"].map((n) =>
      readFile(new URL("../examples/" + n + ".yaml", import.meta.url), "utf8"),
    ),
  );
  assert.deepEqual(
    JSON.parse(await readFile(await download.path(), "utf8")),
    analyze(...texts),
  );
  await p.setViewportSize({ width: 375, height: 812 });
  await p.fill("#search", "");
  await shot("mobile");
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
  );
  await p.click("#swap");
  await p.click("#run");
  await p.waitForSelector('#versions:has-text("2.0.0")');
  assert.equal(await p.locator("#versions code").first().innerText(), "2.0.0");
  await p.locator(".slot button").nth(1).click();
  await p.fill("textarea", "bad: [");
  await p.click("#body button.positive");
  await p.click("#run");
  await p.waitForSelector("#error:visible");
  assert.match(await p.innerText("#error"), /Baseline/);
  const file = fileURLToPath(
    new URL("../examples/before.yaml", import.meta.url),
  );
  await p.locator("input[type=file]").first().setInputFiles(file);
  await p.waitForSelector('.filename:has-text("before.yaml")');
  await p.click("#run");
  await p.waitForSelector("text=No changes detected by the supported rules.");
  assert.deepEqual(errors, []);
  console.log("Browser checks passed");
} finally {
  await browser.close();
}
