import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
assert.equal(
  manifest.extension.engines.zcode,
  `^${packageJson.devDependencies["@zcode-dev/plugin-api"]}`,
);
assert.ok(manifest.extension.grants.includes("sessions.read"));
assert.equal(manifest.extension.protocols.sessions, 1);
assert.equal(manifest.extension.protocols.rows, 4);
assert.equal(manifest.slots["conversation.footer"]?.[0]?.id, "session-statistics");
assert.ok(
  marketplace.plugins.some(
    (plugin) => plugin.name === manifest.name && plugin.source === "./session-statistics-footer",
  ),
  "Local marketplace must point to this plugin source",
);
for (const path of [manifest.extension.main]) {
  const child = relative(root, resolve(root, path));
  assert.ok(
    child && !child.startsWith("..") && !isAbsolute(child),
    "Declared paths must stay inside the plugin",
  );
}
const source = await readFile(resolve(root, "src/extension.ts"), "utf8");
assert.ok(source.includes(".getTokenUsage({ sessionId:"));
assert.ok(source.includes("ctx.sessions.onDidChangeRows"));
assert.ok(source.includes("ctx.context.onDidChange"));
assert.ok(source.includes("ctx.models.onDidGenerate"));
assert.ok(!/\b(?:TODO|FIXME)\b/.test(source), "Replace unresolved implementation placeholders");
const javascript = stripTypeScriptTypes(source, { mode: "strip" });
if (!checkOnly) {
  await mkdir(resolve(root, "dist"), { recursive: true });
  await writeFile(resolve(root, "dist/extension.js"), javascript);
} else {
  assert.equal(
    await readFile(resolve(root, "dist/extension.js"), "utf8"),
    javascript,
    "Rebuild stale extension output",
  );
}
for (const path of [manifest.extension.main, "README.md"]) {
  assert.ok((await stat(resolve(root, path))).isFile(), `Missing resource: ${path}`);
}
console.log(
  JSON.stringify({
    name: manifest.name,
    version: manifest.version,
    grant: "sessions.read",
    action: checkOnly ? "validated" : "built",
  }),
);
