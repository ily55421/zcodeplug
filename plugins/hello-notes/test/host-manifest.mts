// 用宿主（Window Host）自己的清单校验函数检查 extension 与 slots。
// `zcode plugins validate` 由 CLI 执行，不检查这两个键；这里补上同一份 zod 规则的结果。
// 运行（需要 ZCode 源码检出）：
//   node ../../../../ai/ZCode/node_modules/tsx/dist/cli.mjs test/host-manifest.mts [ZCode 仓库路径]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const zcodeRepo = resolve(process.argv[2] ?? join(root, "../../../../ai/ZCode"));
const protocol = await import(
  pathToFileURL(join(zcodeRepo, "packages/shared/src/extension-host/index.ts")).href
);

const manifest = JSON.parse(await readFile(join(root, ".zcode-plugin/plugin.json"), "utf8"));
const source = {
  pluginId: `${manifest.name}@dev`,
  name: manifest.name,
  version: manifest.version,
  rootPath: root,
  dataPath: join(root, ".data"),
};
const { entry, declaration } = protocol.resolvePluginManifest(source, { status: "ok", manifest });
console.log(
  JSON.stringify(
    {
      hostApiVersion: protocol.EXTENSION_API_VERSION,
      extension: entry.extension?.state ?? null,
      slotItems: entry.slotItems.map((item: { slot: string; id: string }) => `${item.slot}:${item.id}`),
      problems: entry.problems,
      ignored: entry.ignored,
      activationEvents: declaration?.activationEvents,
    },
    null,
    2,
  ),
);
assert.equal(entry.extension?.state, "ok", "extension must be ok");
assert.deepEqual(entry.problems, [], "no unusable slot items");
assert.deepEqual(entry.ignored, [], "no unknown slots");
