import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const sourceRoot = process.env.ZCODE_SOURCE_ROOT;
assert.ok(sourceRoot, "Set ZCODE_SOURCE_ROOT to a ZCode source checkout for API type checking.");

const hostRoot = resolve(sourceRoot);
const hostRequire = createRequire(resolve(hostRoot, "package.json"));
const ts = hostRequire("typescript");
const configPath = resolve(root, "tsconfig.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
assert.equal(config.error, undefined, "Unable to read tsconfig.json");

const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, configPath);
const options = {
  ...parsed.options,
  baseUrl: hostRoot,
  ignoreDeprecations: "6.0",
  typeRoots: [resolve(hostRoot, "node_modules/@types")],
  types: ["node"],
  paths: {
    "@zcode-dev/plugin-api": [resolve(hostRoot, "packages/plugin-api/src/contract.ts")],
    "@zcode/shared/*": [resolve(hostRoot, "packages/shared/src/*")],
  },
};
const diagnostics = [
  ...parsed.errors,
  ...ts.getPreEmitDiagnostics(ts.createProgram(parsed.fileNames, options)),
];
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: ts.sys.getCurrentDirectory,
    getCanonicalFileName: (fileName) => fileName,
    getNewLine: () => ts.sys.newLine,
  }));
  process.exitCode = 1;
} else {
  console.log("Type check passed against the configured ZCode source API.");
}
