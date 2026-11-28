// 构建与清单检查。零依赖：用 Node 24 内建的 TypeScript 类型剥离生成 dist/extension.js。
//   node build.mjs          检查清单并构建 dist/
//   node build.mjs --check  只检查，并确认 dist/ 与源码一致（提交或打包前跑）
import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const checkOnly = process.argv.includes("--check");
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), "utf8"));
const exists = (path) => stat(resolve(root, path)).then(() => true, () => false);
const inside = (path) => {
  const child = relative(root, resolve(root, path));
  return Boolean(child) && !child.startsWith("..") && !isAbsolute(child);
};

// 与宿主 extension-slots/components/extensionIcons.ts 的白名单一致；不在里面的显示通用插件图标。
const ICONS = new Set(
  "activity bell bot chart-bar chart-pie pie-chart clock cpu database eye file-text gauge git-branch git-merge git-pull-request globe info layers list log-in log-out message-square puzzle sparkles terminal timer zap".split(
    " ",
  ),
);
// 插槽目录（packages/shared/src/extension-host/slots.ts 的 EXTENSION_SLOTS）。
const SLOTS = {
  "composer.status": { targets: ["command"], max: 1 },
  "sidePane.launcher": { targets: ["view"], max: 5 },
  "nav.primary": { targets: ["view", "surface"], max: 1 },
  "file.viewer": { targets: ["view", "surface"], max: 5 },
  "composer.mention": { targets: ["command", "tool"], max: 3 },
};
const ID = /^[a-z0-9._-]{1,64}$/;

const manifest = await readJson(".zcode-plugin/plugin.json");
const pkg = await readJson("package.json");

// 身份与版本
assert.equal(manifest.name, basename(root), "plugin directory and manifest name must match");
assert.match(manifest.name, /^[a-z0-9][a-z0-9-]{0,63}$/, "manifest name: lower-case, digits and '-'");
assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "manifest version must be x.y.z");
assert.equal(pkg.name, manifest.name, "package.json name must equal manifest name");
assert.equal(pkg.version, manifest.version, "package.json version must equal manifest version");
assert.equal(pkg.type, "module", 'package.json needs "type": "module" (the extension is loaded as ESM)');
const market = await readJson("../marketplace.json");
const listing = market.plugins.find((entry) => entry.name === manifest.name);
assert.ok(listing, "marketplace.json has no entry for this plugin");
assert.equal(listing.version, manifest.version, "marketplace.json version must equal manifest version");

// 组件路径都在插件根目录内且存在
for (const key of ["skills", "commands"]) {
  if (manifest[key] === undefined) continue;
  for (const path of [manifest[key]].flat()) {
    assert.ok(inside(path) && (await exists(path)), `${key}: ${path} must exist inside the plugin`);
  }
}
for (const [name, server] of Object.entries(manifest.mcpServers ?? {})) {
  for (const arg of server.args ?? []) {
    const path = arg.replace("${ZCODE_PLUGIN_ROOT}/", "");
    if (path !== arg) assert.ok(await exists(path), `mcpServers.${name}: ${path} is missing`);
  }
}
assert.equal(manifest.hooks, undefined, "hooks/hooks.json is loaded automatically; do not point manifest.hooks at it");

// extension 与 slots
const extension = manifest.extension;
assert.match(extension.engines.zcode, /^\^?\d+\.\d+\.\d+$/, "engines.zcode must be ^x.y.z or x.y.z");
assert.ok(inside(extension.main), "extension.main must stay inside the plugin");
const commands = new Set((extension.contributes?.commands ?? []).map((command) => command.id));
const views = new Set((extension.contributes?.views ?? []).map((view) => view.id));
const warnings = [];
for (const view of extension.contributes?.views ?? []) {
  if (view.icon && !ICONS.has(view.icon)) warnings.push(`view ${view.id}: icon "${view.icon}" is not in the host whitelist`);
}
const itemIds = new Set();
for (const [slot, items] of Object.entries(manifest.slots ?? {})) {
  const def = SLOTS[slot];
  if (!def) {
    warnings.push(`unknown slot ${slot} is ignored by the host`);
    continue;
  }
  assert.ok(items.length <= def.max, `slots["${slot}"] allows ${def.max} item(s) per plugin`);
  for (const item of items) {
    assert.match(item.id, ID, `slots["${slot}"]: invalid id ${item.id}`);
    assert.ok(!itemIds.has(item.id), `slot item id ${item.id} must be unique across slots`);
    itemIds.add(item.id);
    const [kind, ...rest] = Object.keys(item.target);
    assert.equal(rest.length, 0, `slots["${slot}"].${item.id}: target has exactly one key`);
    assert.ok(def.targets.includes(kind), `slots["${slot}"] does not accept target "${kind}"`);
    if (kind === "command") assert.ok(commands.has(item.target.command), `undeclared command ${item.target.command}`);
    if (kind === "view") assert.ok(views.has(item.target.view), `undeclared view ${item.target.view}`);
    if (item.icon && !ICONS.has(item.icon)) warnings.push(`${item.id}: icon "${item.icon}" is not in the host whitelist`);
  }
}

// 源码约束
const source = await readFile(resolve(root, "src/extension.ts"), "utf8");
const view = await readFile(resolve(root, "src/view.html"), "utf8");
assert.ok(!/from\s+["']@zcode-dev\/plugin-api[^"']*["']/.test(source.replace(/import type[^;]+;/g, "")), "import @zcode-dev/plugin-api with `import type` only");
assert.ok(!/\b(?:TODO|FIXME)\b/.test(source), "resolve TODO/FIXME before building");

const javascript = `// Generated by build.mjs from src/extension.ts. Do not edit.\n${stripTypeScriptTypes(source, { mode: "strip" })}`;
if (checkOnly) {
  assert.equal(await readFile(resolve(root, "dist/extension.js"), "utf8"), javascript, "dist/extension.js is stale; run node build.mjs");
  assert.equal(await readFile(resolve(root, "dist/view.html"), "utf8"), view, "dist/view.html is stale; run node build.mjs");
} else {
  await mkdir(resolve(root, "dist"), { recursive: true });
  await writeFile(resolve(root, "dist/extension.js"), javascript);
  await writeFile(resolve(root, "dist/view.html"), view);
}
assert.ok(await exists(extension.main), `extension.main ${extension.main} is missing`);

for (const warning of warnings) console.warn(`warning: ${warning}`);
console.log(JSON.stringify({ name: manifest.name, version: manifest.version, engines: extension.engines.zcode, action: checkOnly ? "checked" : "built" }));
