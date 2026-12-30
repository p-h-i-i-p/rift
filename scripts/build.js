import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const read = (path) => readFile(path, "utf8");
const bundle = async (file, define = {}) =>
  (
    await build({
      entryPoints: [file],
      write: false,
      bundle: true,
      minify: true,
      platform: "browser",
      target: "es2022",
      define,
      legalComments: "inline",
    })
  ).outputFiles[0].text;
const worker = await bundle("web/worker.js");
const app = await bundle("web/app.js", {
  WORKER_CODE: JSON.stringify(worker),
  SAMPLE: JSON.stringify(
    await Promise.all(
      ["examples/before.yaml", "examples/after.yaml"].map(read),
    ),
  ),
});
const css = await read("web/style.css");
const html = (await read("web/index.html"))
  .replace("/*STYLE*/", () => css)
  .replace("/*SCRIPT*/", () => app.replace(/<\/script/gi, "<\\/script"));
await mkdir("dist", { recursive: true });
await writeFile(
  "dist/Rift.html",
  html +
    "\n<!--\n" +
    (await read("LICENSE")) +
    "\nYAML library notice\n" +
    (await read("node_modules/yaml/LICENSE")) +
    "\n-->\n",
);
console.log("Built dist/Rift.html");
