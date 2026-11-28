import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";

const root = dirname(fileURLToPath(import.meta.url));
const checkOnly = process.argv.includes("--check");
const json = async (path) => JSON.parse(await readFile(resolve(root, path), "utf8"));
const manifest = await json(".zcode-plugin/plugin.json");
const packageJson = await json("package.json");
const marketplace = await json("../marketplace.json");
assert.equal(manifest.name, basename(root), "Plugin directory and manifest name must match");
assert.equal(packageJson.name, manifest.name);
assert.equal(packageJson.version, manifest.version);
assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
assert.equal(manifest.extension.engines.zcode, `^${packageJson.devDependencies["@zcode-dev/plugin-api"]}`);
assert.deepEqual(manifest.extension.grants, ["sessions.read"]);
assert.equal(manifest.extension.protocols.sessions, 1);
assert.equal(manifest.extension.protocols.rows, 4);
const footer = manifest.slots["conversation.footer"];
assert.equal(footer.length, 1);
assert.equal(footer[0].id, "session-statistics");
assert.equal(footer[0].target.command, "open-statistics");
assert.ok(manifest.extension.contributes.commands.some((item) => item.id === footer[0].target.command));
assert.ok(manifest.extension.contributes.views.some((view) => view.id === "statistics" && view.scope === undefined));
const marketplacePlugin = marketplace.plugins.find(
  (plugin) => plugin.name === manifest.name && plugin.source === "./session-statistics-footer",
);
assert.ok(marketplacePlugin, "Local marketplace must point to this plugin source");
assert.equal(marketplacePlugin.version, manifest.version, "Local marketplace version must match the manifest");
assert.deepEqual(marketplacePlugin.extensionSummary.engines, manifest.extension.engines);
assert.deepEqual(marketplacePlugin.extensionSummary.grants, manifest.extension.grants);
assert.ok(marketplacePlugin.componentTypes.includes("extension"));
const changelog = await readFile(resolve(root, "CHANGELOG.md"), "utf8");
assert.ok(changelog.includes(`## [${manifest.version}] - `), "Add a changelog entry for this version");
for (const path of [manifest.extension.main, "./dist/statistics.js", "./dist/view.html"]) {
  const child = relative(root, resolve(root, path));
  assert.ok(child && !child.startsWith("..") && !isAbsolute(child), "Declared paths must stay inside the plugin");
}
if (!checkOnly) await mkdir(resolve(root, "dist"), { recursive: true });
for (const name of ["extension", "statistics"]) {
  const source = await readFile(resolve(root, `src/${name}.ts`), "utf8");
  assert.ok(!/\b(?:TODO|FIXME)\b/.test(source), "Replace unresolved implementation placeholders");
  const javascript = stripTypeScriptTypes(source, { mode: "strip" }).replace(/[ \t]+$/gm, "");
  const target = resolve(root, `dist/${name}.js`);
  if (checkOnly) assert.equal(await readFile(target, "utf8"), javascript, `Rebuild stale ${name} output`);
  else await writeFile(target, javascript);
}
const view = await readFile(resolve(root, "src/view.html"), "utf8");
const scripts = [...view.matchAll(/<script>([\s\S]*?)<\/script>/g)];
assert.equal(scripts.length, 1);
new Script(scripts[0][1], { filename: "view.html" });
assert.ok(!/\b(?:src|href)\s*=\s*["']https?:/i.test(view), "Keep the view self-contained");
if (checkOnly) assert.equal(await readFile(resolve(root, "dist/view.html"), "utf8"), view, "Rebuild stale view output");
else await writeFile(resolve(root, "dist/view.html"), view);
for (const path of [manifest.extension.main, "dist/statistics.js", "dist/view.html", "README.md", "CHANGELOG.md"]) {
  assert.ok((await stat(resolve(root, path))).isFile(), `Missing resource: ${path}`);
}
console.log(JSON.stringify({ name: manifest.name, version: manifest.version, grant: "sessions.read", action: checkOnly ? "validated" : "built" }));
