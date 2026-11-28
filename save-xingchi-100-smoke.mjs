import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(root, "plugins/save-xingchi-100");
const sourceRoot = process.env.ZCODE_SOURCE_ROOT;
const require = createRequire(sourceRoot ? resolve(sourceRoot, "package.json") : import.meta.url);
let JSDOM;
try {
  ({ JSDOM } = require("jsdom"));
} catch {
  // The view test is skipped when the host checkout's test dependency is unavailable.
}
const manifest = JSON.parse(await readFile(resolve(pluginRoot, ".zcode-plugin/plugin.json"), "utf8"));
const pluginVersion = manifest.version;
const { activate, deactivate } = await import(
  pathToFileURL(resolve(pluginRoot, "dist/extension.js")).href
);

const baseSettings = {
  enabled: true,
  client: "zcode",
  protocol: "responses",
  providerId: "provider",
  modelId: "main/model",
  compactProviderId: "provider",
  compactModelId: "summary/model",
  threshold: 90,
  limit: 100,
};
const modelList = [
  { providerId: "provider", modelId: "main/model", providerName: "Provider" },
  { providerId: "provider", modelId: "summary/model", providerName: "Provider" },
];
const session = (id, path) => ({
  sessionId: id,
  workspace: { workspaceIdentity: path, workspacePath: path },
  isDraft: false,
  focused: true,
});
const readyStatus = (sessionId, protocol = "openai-responses", count = 7) => ({
  sessionId,
  phase: "ready",
  count,
  threshold: 90,
  limit: 100,
  revision: 1,
  protocol,
});
const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
};
const disposable = () => ({ dispose() {} });

function harness(options = {}) {
  let settings = { ...baseSettings, ...(options.settings ?? {}) };
  let initialSessions = options.sessions ?? [session("s1", "/workspace/one")];
  const workbenchListeners = new Set();
  const settingsListeners = new Set();
  const contextListeners = new Set();
  const modelListeners = new Set();
  const envListeners = new Set();
  const sets = [];
  const logs = [];
  const slots = [];
  let viewDefinition;
  let modelListCalls = 0;
  let statusCalls = 0;
  let visibleCalls = 0;
  let grantCalls = 0;

  const ctx = {
    extension: { id: "save-xingchi-100", version: pluginVersion, path: pluginRoot, dataPath: "" },
    log: {
      info(...args) { logs.push({ level: "info", args }); },
      warn(...args) { logs.push({ level: "warn", args }); },
      error(...args) { logs.push({ level: "error", args }); },
    },
    slots: {
      update(itemId, patch, scope) { slots.push({ itemId, patch, scope }); },
    },
    commands: { register() { return disposable(); } },
    views: {
      register(_id, definition) { viewDefinition = definition; return disposable(); },
      async open() {},
    },
    settings: {
      async get() { return { values: { ...settings } }; },
      onDidChange(listener) { settingsListeners.add(listener); return disposable(); },
    },
    env: {
      async get() {
        return options.envGet ? options.envGet() : { locale: "en-US" };
      },
      onDidChange(listener) { envListeners.add(listener); return disposable(); },
    },
    workbench: {
      async visibleSessions() {
        visibleCalls++;
        return options.visibleSessions ? options.visibleSessions() : initialSessions;
      },
      onDidChange(listener) { workbenchListeners.add(listener); return disposable(); },
    },
    models: {
      async list() {
        modelListCalls++;
        return options.modelsList ? options.modelsList() : modelList;
      },
      onDidGenerate(listener) { modelListeners.add(listener); return disposable(); },
    },
    context: {
      async setCompactionPolicy(input) {
        sets.push(structuredClone(input));
        return options.setPolicy ? options.setPolicy(input, sets.length) : { applied: true };
      },
      async getCompactionStatus({ sessionId }) {
        statusCalls++;
        return options.getStatus ? options.getStatus(sessionId, statusCalls) : readyStatus(sessionId);
      },
      onDidChange(listener) { contextListeners.add(listener); return disposable(); },
    },
    grants: {
      async request() { grantCalls++; },
    },
  };

  return {
    ctx,
    sets,
    logs,
    slots,
    get modelListCalls() { return modelListCalls; },
    get statusCalls() { return statusCalls; },
    get visibleCalls() { return visibleCalls; },
    get grantCalls() { return grantCalls; },
    get viewDefinition() { return viewDefinition; },
    emitWorkbench(next) {
      initialSessions = next;
      for (const listener of workbenchListeners) listener({ sessions: next });
    },
    emitSettings(next) {
      settings = { ...settings, ...next };
      for (const listener of settingsListeners) listener({ values: { ...settings } });
    },
    emitContext(sessionId) {
      for (const listener of contextListeners) listener({ sessionId, revision: 2 });
    },
    emitLocale(locale) {
      for (const listener of envListeners) listener({ locale });
    },
    emitGenerate(sessionId) {
      for (const listener of modelListeners) listener({ sessionId, phase: "final" });
    },
    snapshot(sessionId = "s1", scope = { kind: "session", sessionId }) {
      return viewDefinition.tools.state.run({}, { view: { scope } });
    },
    async refresh(sessionId = "s1") {
      return viewDefinition.tools.refresh.run({}, { view: { scope: { kind: "session", sessionId } } });
    },
  };
}

const policySets = (h) => h.sets.filter((entry) => entry.policy !== null);
const clearSets = (h) => h.sets.filter((entry) => entry.policy === null);

test("market metadata stays synchronized and automation defaults off", async () => {
  const packageJson = JSON.parse(await readFile(resolve(pluginRoot, "package.json"), "utf8"));
  const localManifest = JSON.parse(await readFile(resolve(pluginRoot, ".zcode-plugin/plugin.json"), "utf8"));
  const marketplace = JSON.parse(await readFile(resolve(root, "plugins/marketplace.json"), "utf8"));
  const entry = marketplace.plugins.find((item) => item.name === "save-xingchi-100");
  assert.equal(packageJson.version, pluginVersion);
  assert.equal(localManifest.version, pluginVersion);
  assert.equal(entry.version, pluginVersion);
  assert.equal(entry.source, "./save-xingchi-100");
  assert.equal(localManifest.userConfig.enabled.default, false);
  assert.equal(localManifest.userConfig.protocol.default, "responses");
  assert.match(localManifest.userConfig.protocol.description, /Chat Completions/);
});

test("default disabled activation does not register automation", async () => {
  const h = harness({ settings: { enabled: false } });
  await activate(h.ctx);
  await flush();
  assert.equal(h.visibleCalls, 1);
  assert.equal(policySets(h).length, 0);
  assert.equal(h.snapshot().enabled, false);
  assert.equal(h.snapshot().label, "Guard off");
  assert.equal(h.modelListCalls, 0);
  await deactivate();
});

test("initial host locale is applied before the first state snapshot", async () => {
  const h = harness({ envGet: async () => ({ locale: "zh-CN" }) });
  await activate(h.ctx);
  await flush();
  assert.equal(h.snapshot().locale, "zh-CN");
  assert.match(h.snapshot().label, /^本地请求/);
  await deactivate();
});

test("refresh retries failed visible-session discovery and registers the recovered workspace", async () => {
  let available = false;
  const h = harness({
    visibleSessions: async () => {
      if (!available) throw Object.assign(new Error("private path"), { code: "workbench-offline" });
      return [session("retry", "/workspace/recovered")];
    },
  });
  await activate(h.ctx);
  await flush();
  assert.equal(h.snapshot().workbenchError.code, "workbench-offline");
  assert.equal(h.snapshot().statusStale, true);
  assert.equal(h.snapshot().label, "Host unavailable");

  available = true;
  const state = await h.refresh("retry");
  assert.equal(h.visibleCalls, 2);
  assert.equal(state.workbenchError, null);
  assert.equal(state.statusStale, false);
  assert.ok(policySets(h).some((entry) => entry.workspace.workspacePath === "/workspace/recovered"));
  await deactivate();
});

test("initial visibleSessions loses to a newer subscription report and registered workspaces clean up separately", async () => {
  let resolveVisible;
  const visible = new Promise((resolve) => { resolveVisible = resolve; });
  const h = harness({ visibleSessions: () => visible });
  const activation = activate(h.ctx);
  await flush();
  assert.equal(h.visibleCalls, 1);
  h.emitWorkbench([session("b", "/workspace/b")]);
  await flush();
  resolveVisible([session("a", "/workspace/a")]);
  await activation;
  await flush();
  assert.deepEqual(
    [...new Set(policySets(h).map((entry) => entry.workspace.workspacePath))],
    ["/workspace/b"],
  );

  h.emitWorkbench([session("c", "/workspace/c")]);
  await flush();
  assert.deepEqual(
    [...new Set(policySets(h).map((entry) => entry.workspace.workspacePath))],
    ["/workspace/b", "/workspace/c"],
  );
  await deactivate();
  assert.deepEqual(
    clearSets(h).map((entry) => entry.workspace.workspacePath).sort(),
    ["/workspace/b", "/workspace/c"],
  );
});

test("models.list failure keeps registering configured IDs and exposes a non-blocking warning", async () => {
  let fail = false;
  const secret = "https://internal.invalid/?token=super-secret";
  const h = harness({
    modelsList: async () => {
      if (fail) throw Object.assign(new Error(secret), { code: "models-unavailable" });
      return modelList;
    },
  });
  await activate(h.ctx);
  await flush();
  const before = h.sets.length;
  fail = true;
  const state = await h.refresh();
  const newSets = h.sets.slice(before);
  assert.ok(newSets.some((entry) => entry.policy?.modelId === "main/model"));
  assert.equal(newSets.some((entry) => entry.policy === null), false);
  assert.equal(state.policyError, null);
  assert.equal(state.statusStale, false);
  assert.equal(state.modelListWarning.code, "models-unavailable");
  assert.match(state.modelListWarning.reason, /still|continues|继续|仍/);
  assert.ok(h.logs.some((entry) => entry.args[0] === "save-xingchi-100 models" && entry.args[1].count === 2));
  assert.ok(h.logs.some((entry) => entry.args[0] === "save-xingchi-100 models failed" && entry.args[1].code === "models-unavailable"));
  assert.equal(JSON.stringify(h.logs).includes("super-secret"), false);
  await deactivate();
});

test("a successful model list with missing IDs blocks clearly and clears the old policy", async () => {
  let list = modelList;
  const h = harness({ modelsList: async () => list });
  await activate(h.ctx);
  await flush();
  assert.equal(policySets(h).length, 1);
  list = [{ providerId: "provider", modelId: "other", providerName: "Provider" }];
  const state = await h.refresh();
  assert.equal(state.policyError.code, "configured-model-missing");
  assert.equal(state.statusStale, true);
  assert.match(state.policyError.reason, /main\/model/);
  assert.ok(clearSets(h).some((entry) => entry.workspace.workspacePath === "/workspace/one"));
  await deactivate();
});

test("configuration accepts the narrowest valid range and rejects invalid boundaries", async () => {
  const valid = harness({ settings: { threshold: 1, limit: 2 } });
  await activate(valid.ctx);
  await flush();
  assert.equal(policySets(valid)[0].policy.threshold, 1);
  assert.equal(policySets(valid)[0].policy.limit, 2);
  await deactivate();

  for (const settings of [
    { threshold: 0 },
    { threshold: 100 },
    { threshold: 1.5 },
    { limit: 101 },
  ]) {
    const h = harness({ settings });
    await activate(h.ctx);
    await flush();
    assert.equal(policySets(h).length, 0);
    assert.equal(h.snapshot().policyError.code, "invalid-configuration");
    await deactivate();
  }
});

test("chat-completions policy and actual adapter protocol are surfaced", async () => {
  const h = harness({
    settings: { protocol: "chat-completions" },
    getStatus: async (sessionId) => readyStatus(sessionId, "openai-chat-completions", 11),
  });
  await activate(h.ctx);
  await flush();
  assert.equal(policySets(h)[0].policy.protocol, "chat-completions");
  const state = h.snapshot();
  assert.equal(state.configuredProtocol, "chat-completions");
  assert.equal(state.effectiveProtocol, "chat-completions");
  assert.equal(state.effectiveProtocolId, "openai-chat-completions");
  assert.equal(state.statusStale, false);
  await deactivate();
});

test("null status becomes unavailable instead of endless syncing", async () => {
  const h = harness({ getStatus: async () => null });
  await activate(h.ctx);
  await flush();
  const state = h.snapshot();
  assert.equal(state.status, null);
  assert.equal(state.statusError.code, "status-unavailable");
  assert.equal(state.statusStale, true);
  assert.equal(state.label, "Host unavailable");
  assert.notEqual(state.label, "Syncing");
  await deactivate();
});

test("status failure marks cached count stale and logs only a sanitized code", async () => {
  let fail = false;
  const secret = "https://internal.invalid/?token=status-secret";
  const h = harness({
    getStatus: async (sessionId) => {
      if (fail) throw Object.assign(new Error(secret), { code: "forbidden" });
      return readyStatus(sessionId, "openai-responses", 7);
    },
  });
  await activate(h.ctx);
  await flush();
  assert.equal(h.snapshot().status.count, 7);
  fail = true;
  h.emitContext("s1");
  await flush();
  const state = h.snapshot();
  assert.equal(state.status.count, 7);
  assert.equal(state.statusStale, true);
  assert.equal(state.statusError.code, "forbidden");
  assert.equal(state.label, "Grant access");
  const latestScoped = h.slots.filter((entry) => entry.scope?.sessionId === "s1").at(-1);
  assert.equal(latestScoped.patch.text.includes("7/100"), false);
  assert.ok(h.logs.some((entry) => entry.args[0] === "save-xingchi-100 status failed" && entry.args[1].code === "forbidden"));
  assert.equal(JSON.stringify(h.logs).includes("status-secret"), false);
  await deactivate();
});

test("policy set failure marks status stale and exposes the host error code", async () => {
  const secret = "https://internal.invalid/?token=policy-secret";
  const h = harness({
    setPolicy: async (input) => {
      if (input.policy) throw Object.assign(new Error(secret), { code: "not-granted" });
      return { applied: true };
    },
  });
  await activate(h.ctx);
  await flush();
  const state = h.snapshot();
  assert.equal(state.policyError.code, "not-granted");
  assert.equal(state.policyError.kind, "permission");
  assert.equal(state.statusStale, true);
  assert.equal(state.label, "Grant access");
  assert.ok(h.logs.some((entry) => entry.args[0] === "save-xingchi-100 policy set failed" && entry.args[1].code === "not-granted"));
  assert.equal(JSON.stringify(h.logs).includes("policy-secret"), false);
  await deactivate();
});

test("failed policy cleanup is logged with a sanitized code", async () => {
  const secret = "https://internal.invalid/?token=cleanup-secret";
  const h = harness({
    setPolicy: async (input) => {
      if (!input.policy) throw Object.assign(new Error(secret), { code: "forbidden" });
      return { applied: true };
    },
  });
  await activate(h.ctx);
  await flush();
  await deactivate();
  assert.equal(clearSets(h).length, 1);
  assert.ok(h.logs.some((entry) => entry.args[0] === "save-xingchi-100 policy clear failed" && entry.args[1].code === "forbidden"));
  assert.equal(JSON.stringify(h.logs).includes("cleanup-secret"), false);
});

test("view labels cached counts, hides progress, and shows required/actual protocols and error codes", { skip: JSDOM ? false : "Set ZCODE_SOURCE_ROOT to a ZCode checkout with jsdom to run the view test." }, async () => {
  const html = await readFile(resolve(pluginRoot, "dist/view.html"), "utf8");
  const state = {
    locale: "en-US",
    version: pluginVersion,
    label: "Host unavailable",
    enabled: true,
    settings: { ...baseSettings, protocol: "chat-completions" },
    configuredProtocol: "chat-completions",
    effectiveProtocol: "chat-completions",
    effectiveProtocolId: "openai-chat-completions",
    status: { ...readyStatus("s1", "openai-chat-completions", 12), reason: "cached" },
    statusStale: true,
    policyError: { kind: "unavailable", code: "set-failed", reason: "Policy write failed" },
    statusError: null,
    modelListWarning: null,
    models: modelList,
    sessionId: "s1",
  };
  const host = {
    theme: "light",
    hostContext: { styles: { variables: {} } },
    ready: async () => {},
    listResources: async () => ({ resources: [{ uri: "ui://save-xingchi-100/state" }] }),
    subscribeResource: async () => {},
    subscribe() {},
    onResourceUpdated() {},
    callTool: async (name) => name === "state" ? { structuredContent: state } : { structuredContent: state },
  };
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    beforeParse(window) { window.zcode = host; },
  });
  await flush();
  const document = dom.window.document;
  assert.equal(document.body.dataset.ready, "true");
  assert.match(document.getElementById("count").textContent, /Cached count \(stale\) 12 \/ 100/);
  assert.equal(document.getElementById("progress").hidden, true);
  const facts = document.getElementById("facts").textContent;
  assert.match(facts, /Required protocolchat-completions/);
  assert.match(facts, /Actual adapter protocolchat-completions \(openai-chat-completions\) \(cached\)/);
  assert.match(facts, /Policy errorPolicy write failed\nset-failed/);
  assert.match(document.getElementById("guidance").textContent, /Cached information/);
  dom.window.close();
});
