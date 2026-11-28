// 冒烟测试：不启动 ZCode，分别验证 MCP 服务（stdio）、SessionStart Hook 与扩展入口（假 ctx）。
// 先 node build.mjs，再 node test/smoke.mjs。全部数据写在系统临时目录，结束后删除。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = await mkdtemp(join(tmpdir(), "hello-notes-smoke-"));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function testMcp() {
  const child = spawn(process.execPath, [join(root, "mcp/server.mjs")], {
    env: { ...process.env, HELLO_NOTES_DATA: dataDir, HELLO_NOTES_MAX: "3" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const waiting = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line); // stdout 只能有协议消息，否则这里抛错
    waiting.get(message.id)?.(message);
  });
  let next = 0;
  const request = (method, params) =>
    new Promise((done) => {
      const id = ++next;
      waiting.set(id, done);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const callTool = async (name, args) => (await request("tools/call", { name, arguments: args })).result;

  const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const tools = (await request("tools/list", {})).result.tools.map((tool) => tool.name);
  assert.deepEqual(tools, ["add_note", "list_notes", "delete_note"]);

  const first = await callTool("add_note", { text: "Deploy window is Friday 18:00", tags: ["ops"] });
  assert.ok(!first.isError && first.structuredContent.note.id.startsWith("n_"));
  await Promise.all([callTool("add_note", { text: "Use pnpm 10" }), callTool("add_note", { text: "Ask Li about the API key rotation" })]);
  const full = await callTool("add_note", { text: "one too many" });
  assert.ok(full.isError && full.content[0].text.startsWith("limit-exceeded"), "note limit from user_config");
  const empty = await callTool("add_note", { text: "   " });
  assert.ok(empty.isError && empty.content[0].text.startsWith("invalid-input"));

  const listed = await callTool("list_notes", { query: "ops" });
  assert.equal(listed.structuredContent.notes.length, 1);
  const removed = await callTool("delete_note", { id: first.structuredContent.note.id });
  assert.equal(removed.structuredContent.deleted, true);
  assert.equal((await callTool("list_notes", {})).structuredContent.notes.length, 2);

  const unknown = await request("resources/list", {});
  assert.equal(unknown.error.code, -32601);
  child.stdin.end();
  await new Promise((done) => child.on("exit", done));
  assert.match(stderr, /\[hello-notes\] ready/, "diagnostics go to stderr");
}

async function runHook(env) {
  const child = spawn(process.execPath, [join(root, "hooks/session-start.mjs")], { env: { ...process.env, ...env } });
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stdin.end(JSON.stringify({ hookEventName: "SessionStart", source: "startup", sessionId: "sess_smoke", cwd: root }));
  const code = await new Promise((done) => child.on("exit", done));
  assert.equal(code, 0);
  return stdout;
}

async function testHook() {
  const output = JSON.parse(await runHook({ ZCODE_PLUGIN_DATA: dataDir }));
  assert.equal(output.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(output.hookSpecificOutput.additionalContext, /2 saved note/);
  const emptyDir = await mkdtemp(join(tmpdir(), "hello-notes-empty-"));
  assert.equal(await runHook({ ZCODE_PLUGIN_DATA: emptyDir }), "", "no notes, no context");
  await rm(emptyDir, { recursive: true, force: true });
}

async function testExtension() {
  const commands = new Map();
  const views = new Map();
  const slots = new Map();
  const disposable = () => ({ dispose() {} });
  const ctx = {
    extension: { id: "hello-notes@smoke", version: "0.1.0", path: root, dataPath: dataDir },
    log: { info() {}, warn: (...args) => console.warn("[ext warn]", ...args), error: (...args) => console.error("[ext error]", ...args) },
    commands: { register: (id, run) => (commands.set(id, run), disposable()) },
    slots: { update: (id, patch, scope = "app") => slots.set(`${id}|${JSON.stringify(scope)}`, patch) },
    views: { register: (id, view) => (views.set(id, view), disposable()), open: async () => undefined },
    settings: { get: async () => ({ values: { maxNotes: 3, showStatus: true } }), onDidChange: disposable },
    env: { get: async () => ({ locale: "zh-CN" }), onDidChange: disposable },
  };
  const module = await import(pathToFileURL(join(root, "dist/extension.js")).href);
  await module.activate(ctx);
  assert.deepEqual([...commands.keys()].sort(), ["open-notes", "search-notes"]);
  assert.equal(slots.get('notes-count|"app"').text, "笔记 2");

  const items = await commands.get("search-notes")({ scope: { kind: "app" }, args: { query: "pnpm" } });
  assert.equal(items.length, 1);
  assert.match(items[0].insertText, /^\[note n_\w+\] Use pnpm 10$/);

  const view = views.get("notes");
  const instance = { id: "v1", viewId: "notes", scope: { kind: "app" }, notify() {}, onDidClose: disposable };
  await view.onDidOpen(instance);
  const call = { view: instance };
  assert.equal((await view.tools.snapshot.run({}, call)).notes.length, 2);
  const added = await view.tools.add.run({ text: "added from the view" }, call);
  assert.equal(added.notes[0].text, "added from the view");
  await assert.rejects(view.tools.add.run({ text: "over the limit" }, call), /at most 3 notes/);

  // 模拟 MCP 服务在另一个进程删掉一条：扩展经文件系统事件刷新插槽
  const { deleteNote } = await import(pathToFileURL(join(root, "lib/notes-store.mjs")).href);
  await deleteNote(dataDir, added.notes[0].id);
  for (let i = 0; i < 40 && slots.get('notes-count|"app"').text !== "笔记 2"; i++) await delay(50);
  assert.equal(slots.get('notes-count|"app"').text, "笔记 2", "watch picks up external writes");
  module.deactivate();
}

try {
  await testMcp();
  await testHook();
  await testExtension();
  console.log("smoke: mcp, hook and extension passed");
} finally {
  await rm(dataDir, { recursive: true, force: true });
}
