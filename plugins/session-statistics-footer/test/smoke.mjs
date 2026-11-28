import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const sessionId = "session-smoke";
const stateUri = "ui://session-statistics-footer/state";
const disposable = (dispose = () => {}) => ({ dispose });
const page = (rows = [], logEpoch = "epoch-1", hasMore = false) => ({ logEpoch, rows, hasMore });
const header = (rowId = 1, extra = {}) => ({
  kind: "turnHeader", rowId, turnId: `turn-${rowId}`, state: "completed", activeMs: 1000, ...extra,
});
const usage = (extra = {}) => ({
  inputTokens: 1000, outputTokens: 200, reasoningTokens: 50,
  cacheReadTokens: 100, cacheCreationTokens: 0, totalTokens: 1200,
  modelRequestCount: 7, modelErrorCount: 1, inputBaselineBySource: {}, ...extra,
});
const context = (extra = {}) => ({
  phase: "draft-preview", tokenMethod: "estimated", estimatedTokens: 195000,
  model: { contextWindow: 1050000 }, categories: [], ...extra,
});
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function createHarness(options = {}) {
  const commands = new Map();
  const slots = new Map();
  const definitions = new Map();
  const opened = [];
  const notifications = [];
  const reads = [];
  const subscriptions = [];
  let metricsListener;
  let contextListener;
  let workbenchListener;
  let localeListener;
  let currentContext = options.context ?? null;
  let warningCount = 0;
  let tokenRequests = 0;
  let contextRequests = 0;
  const ctx = {
    extension: { id: "session-statistics-footer@smoke", version: "0.2.0", path: root, dataPath: root },
    log: { info() {}, warn: () => { warningCount += 1; }, error() {} },
    commands: { register: (id, run) => (commands.set(id, run), disposable()) },
    slots: { update: (id, patch, scope) => slots.set(`${id}|${scope.sessionId}`, patch) },
    views: {
      register: (id, definition) => (definitions.set(id, definition), disposable()),
      open: async (id, binding) => {
        const closeListeners = [];
        const view = {
          id: `smoke-view-${opened.length}`, sessionId: binding.sessionId,
          notify: (uri) => notifications.push({ sessionId: binding.sessionId, uri }),
          onDidClose: (listener) => (closeListeners.push(listener), disposable()),
        };
        opened.push({ id, binding, view, close: () => closeListeners.forEach((listener) => listener()) });
        definitions.get(id).onDidOpen?.(view);
        return view;
      },
    },
    sessions: {
      getTokenUsage: (input) => {
        tokenRequests += 1;
        return Promise.resolve(options.getTokenUsage ? options.getTokenUsage(input, tokenRequests) : usage());
      },
      onDidChangeRows: (input, listener, onError) => {
        const subscription = { input, listener, onError, disposed: false };
        subscriptions.push(subscription);
        return disposable(() => { subscription.disposed = true; });
      },
      readRows: (input) => {
        reads.push(input);
        return Promise.resolve(options.readRows ? options.readRows(input) : page());
      },
    },
    context: {
      get: (input) => {
        contextRequests += 1;
        return Promise.resolve(options.getContext ? options.getContext(input, contextRequests) : currentContext);
      },
      onDidChange: (listener) => ((contextListener = listener), disposable()),
    },
    models: { onDidGenerate: (listener) => ((metricsListener = listener), disposable()) },
    workbench: {
      visibleSessions: () => options.visibleSessions ?? Promise.resolve([{ sessionId, focused: true }]),
      onDidChange: (listener) => ((workbenchListener = listener), disposable()),
    },
    env: {
      get: () => options.environment ?? Promise.resolve({ locale: "zh-CN" }),
      onDidChange: (listener) => ((localeListener = listener), disposable()),
    },
  };
  return {
    ctx, commands, slots, definitions, opened, notifications, reads, subscriptions,
    warningCount: () => warningCount,
    tokenRequests: () => tokenRequests,
    contextRequests: () => contextRequests,
    emitRows: (event) => subscriptions.at(-1).listener(event),
    emitRowsError: (error) => subscriptions.at(-1).onError(error),
    emitMetrics: (metrics) => metricsListener({ sessionId, ...metrics }),
    reportSessions: (sessions) => workbenchListener({ sessions }),
    setLocale: (locale) => localeListener({ locale }),
    updateContext: (next) => { currentContext = next; contextListener({ sessionId }); },
    command: (id, scope = { kind: "session", sessionId }) => commands.get(id)({ scope, args: {} }),
    snapshot: (boundSessionId = sessionId) => definitions.get("statistics").tools.snapshot.run({}, {
      view: { id: "snapshot-view", sessionId: boundSessionId },
    }),
    currentFooter: () => slots.get(`session-statistics|${sessionId}`),
  };
}

async function waitFor(predicate, message) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await predicate()) return;
    await delay(5);
  }
  assert.fail(message);
}
const settle = () => delay(0);
function detail(snapshot, sectionId, label) {
  const row = snapshot.sections.find((section) => section.id === sectionId)?.rows.find((entry) => entry.label === label);
  assert.ok(row, `missing ${sectionId}/${label}`);
  return row;
}
async function start(module, harness, rows = [], logEpoch = "epoch-1") {
  await module.activate(harness.ctx);
  await waitFor(() => harness.subscriptions.length === 1, "rows subscription");
  harness.emitRows({ kind: "reset", logEpoch, revision: 1, rows });
  await waitFor(async () => (await harness.snapshot()).status === "ready", "history ready");
  await settle();
}

async function testDisplayAndScopedView(module) {
  const rows = [header(1, { state: "running", startedAt: Date.now() - 60000 }),
    { kind: "toolCall", rowId: 2, toolCallId: "tool-1", toolName: "read" }];
  const harness = createHarness({ readRows: () => page(rows), context: context() });
  await start(module, harness, rows);
  harness.emitMetrics({ phase: "streaming", outputTokensPerSecond: 8.5 });
  const footer = harness.currentFooter();
  assert.equal(footer.text, "上下文 ≈195K/1.05M (18.6%) · 累计 1.2K · ≈8.5 tok/s · 1s · 1轮 · 1次工具");
  assert.match(footer.tooltip, /上下文 195,000\/1,050,000 \(当前草稿 · 字符估算\)/);
  assert.match(footer.tooltip, /会话合计 1,200 tokens/);
  assert.ok(footer.text.length <= 160);
  assert.ok(footer.tooltip.length <= 200);

  await harness.command("open-statistics", { kind: "global" });
  await harness.command("open-statistics", { kind: "session", sessionId: "missing" });
  assert.equal(harness.opened.length, 0, "only visible session scopes open a view");
  await harness.command("open-statistics");
  assert.equal(harness.opened.length, 1);
  assert.equal(harness.opened[0].id, "statistics");
  assert.deepEqual(harness.opened[0].binding, { sessionId });
  const snapshot = await harness.snapshot(harness.opened[0].view.sessionId);
  assert.equal(snapshot.sessionId, sessionId);
  assert.equal(snapshot.stateUri, stateUri);
  assert.equal(snapshot.status, "ready");
  assert.equal(snapshot.headline, "剩余 ≈855K tokens");
  assert.equal(detail(snapshot, "session", "会话合计").detail, "1,200 tokens");
  assert.equal(detail(snapshot, "tools", "工具使用").value, "1 种工具 · 1 次调用");
  assert.equal(detail(snapshot, "tools", "会话轮次").value, "1");
  assert.equal(detail(snapshot, "tools", "模型请求 / 错误").value, "7 / 1");
  assert.equal(detail(snapshot, "usage", "缓存命中率").value, "—");
  assert.match(detail(snapshot, "usage", "缓存命中率").detail, /覆盖范围不同/);

  harness.updateContext(context({ phase: "request", providerContextTokens: 40000 }));
  await waitFor(async () => (await harness.snapshot()).contextPercent === 40000 / 1050000 * 100, "provider context update");
  assert.match(harness.currentFooter().text, /^上下文 40K\/1\.05M/);
  assert.match(harness.currentFooter().tooltip, /服务商报告/);
  assert.ok(harness.notifications.some((entry) => entry.uri === stateUri && entry.sessionId === sessionId));
  const resource = harness.definitions.get("statistics").resources[stateUri];
  assert.equal(JSON.parse(await resource.read({ view: harness.opened[0].view })).sessionId, sessionId);

  harness.reportSessions([]);
  assert.deepEqual(harness.currentFooter(), { text: null, tooltip: null, visible: null });
  assert.equal(harness.subscriptions[0].disposed, true);
  assert.equal((await harness.snapshot()).status, "closed");
  assert.equal((await harness.snapshot()).headline, "会话已离开当前界面");
  assert.deepEqual((await harness.snapshot()).sections, []);
  assert.deepEqual(harness.notifications.at(-1), { sessionId, uri: stateUri });
}

async function testRefreshRetriesHistory(module) {
  const first = deferred();
  const rows = [header(1, { activeMs: 1800 })];
  let reads = 0;
  const harness = createHarness({ readRows: () => ++reads === 1 ? first.promise : page(rows) });
  await module.activate(harness.ctx);
  await waitFor(() => harness.subscriptions.length === 1, "rows subscription");
  harness.emitRows({ kind: "reset", logEpoch: "epoch-1", revision: 1, rows });
  assert.equal(harness.currentFooter().visible, true);
  assert.match(harness.currentFooter().text, /统计加载中/);
  assert.equal((await harness.snapshot()).status, "loading");
  first.reject(new Error("temporary read failure"));
  await waitFor(() => harness.warningCount() === 1, "history failure");
  assert.equal(harness.currentFooter().visible, true);
  assert.match(harness.currentFooter().text, /统计暂不可用/);
  assert.equal((await harness.snapshot()).status, "unavailable");
  await harness.command("refresh");
  await waitFor(async () => (await harness.snapshot()).status === "ready", "history recovery");
  assert.equal(reads, 2);
  assert.match(harness.currentFooter().text, / · 1s · /);
  assert.doesNotMatch(harness.currentFooter().text, /≈1s/);
  harness.emitRowsError(new Error("subscription ended"));
  assert.equal((await harness.snapshot()).status, "unavailable");
  assert.equal(harness.subscriptions[0].disposed, true);
  await harness.command("refresh");
  await waitFor(async () => (await harness.snapshot()).status === "ready", "subscription recovery");
  assert.equal(harness.subscriptions.length, 2);
  assert.equal(reads, 3);
}

async function testEmptyLoadingAndClosedView(module) {
  const harness = createHarness();
  await module.activate(harness.ctx);
  await waitFor(() => harness.currentFooter()?.text.includes("统计加载中"), "visible loading footer");
  assert.equal(harness.currentFooter().visible, true);
  harness.emitRows({ kind: "reset", logEpoch: "epoch-1", revision: 1, rows: [] });
  await waitFor(async () => (await harness.snapshot()).status === "ready", "empty history ready");
  assert.match(harness.currentFooter().text, /0s · 0轮 · 0次工具/);
  assert.equal(harness.currentFooter().visible, true);
  await harness.command("open-statistics");
  harness.opened[0].close();
  const count = harness.notifications.length;
  harness.updateContext(context());
  await settle();
  assert.equal(harness.notifications.length, count, "closed views stop receiving notifications");
  harness.reportSessions([]);
  assert.equal(harness.currentFooter().visible, null);
}

async function testCompletionWithoutMetrics(module) {
  const rows = [header(1, { state: "running", activeMs: 1000 })];
  const harness = createHarness({ readRows: () => page(rows), getTokenUsage: (_input, request) =>
    usage({ totalTokens: request === 1 ? 1200 : 9876 }) });
  await start(module, harness, rows);
  harness.emitRows({ kind: "rows", logEpoch: "epoch-1", revision: 2,
    upserted: [header(1, { activeMs: 2156000, outputTokens: 876 })] });
  await waitFor(async () => detail(await harness.snapshot(), "session", "会话合计").detail === "9,876 tokens", "completion refreshes usage without final metrics");
  assert.equal(harness.tokenRequests(), 2);
  assert.match(harness.currentFooter().text, /35m 56s/);
  const snapshot = await harness.snapshot();
  assert.equal(detail(snapshot, "turn", "本轮输出").detail, "876 tokens");
  assert.equal(detail(snapshot, "turn", "本轮合计").value, "—");
  assert.equal(detail(snapshot, "turn", "生成速度").value, "—");
  harness.setLocale("en-US");
  assert.match(harness.currentFooter().text, /^Context — · Total 9\.88K .*35m 56s/);
}

async function testConcurrentRefresh(module) {
  const tokens = [];
  const contexts = [];
  const harness = createHarness({
    getTokenUsage: () => { const request = deferred(); tokens.push(request); return request.promise; },
    getContext: () => { const request = deferred(); contexts.push(request); return request.promise; },
  });
  await start(module, harness);
  await harness.command("refresh");
  await harness.command("refresh");
  assert.equal(tokens.length, 1, "concurrent token refreshes are serialized");
  assert.equal(contexts.length, 3);
  contexts[2].resolve(context({ providerContextTokens: 300000 }));
  await waitFor(async () => (await harness.snapshot()).contextPercent === 300000 / 1050000 * 100, "latest context wins");
  contexts[0].resolve(context({ providerContextTokens: 100000 }));
  contexts[1].resolve(context({ providerContextTokens: 200000 }));
  tokens[0].resolve(usage({ totalTokens: 1111 }));
  await waitFor(() => tokens.length === 2, "one queued token refresh");
  tokens[1].resolve(usage({ totalTokens: 9999 }));
  await waitFor(async () => detail(await harness.snapshot(), "session", "会话合计").detail === "9,999 tokens", "latest usage wins");
  await settle();
  assert.equal(tokens.length, 2, "refresh requests coalesce");
  assert.equal((await harness.snapshot()).contextPercent, 300000 / 1050000 * 100, "late context results cannot overwrite current data");
}

async function testPaginatedHistory(module) {
  const second = deferred();
  const newest = [header(201), { kind: "toolCall", rowId: 202, toolCallId: "new-tool", toolName: "read" }];
  const harness = createHarness({ readRows: ({ beforeRowId }) => beforeRowId === undefined
    ? page(newest, "epoch-1", true) : second.promise });
  await module.activate(harness.ctx);
  await waitFor(() => harness.subscriptions.length === 1, "rows subscription");
  harness.emitRows({ kind: "reset", logEpoch: "epoch-1", revision: 1, rows: newest });
  await waitFor(() => harness.reads.length === 2, "history cursor requests older page");
  assert.deepEqual(harness.reads, [{ sessionId, limit: 200 }, { sessionId, limit: 200, beforeRowId: 201 }]);
  harness.emitRows({ kind: "rows", logEpoch: "epoch-1", revision: 2,
    upserted: [{ kind: "toolCall", rowId: 202, toolCallId: "new-tool", toolName: "write" },
      { kind: "toolCall", rowId: 203, toolCallId: "live-tool", toolName: "read" }] });
  second.resolve(page([header(1), { kind: "toolCall", rowId: 2, toolCallId: "old-tool", toolName: "read" }]));
  await waitFor(async () => (await harness.snapshot()).status === "ready", "all pages loaded");
  const snapshot = await harness.snapshot();
  assert.equal(detail(snapshot, "tools", "会话轮次").value, "2");
  assert.equal(detail(snapshot, "tools", "工具使用").value, "2 种工具 · 3 次调用", "live updates overlay older history");
}

async function testMalformedHistory(module, empty) {
  let calls = 0;
  const harness = createHarness({ readRows: () => {
    calls += 1;
    return page(empty ? [] : [header(5)], "epoch-1", true);
  } });
  await module.activate(harness.ctx);
  await waitFor(() => harness.subscriptions.length === 1, "rows subscription");
  harness.emitRows({ kind: "reset", logEpoch: "epoch-1", revision: 1, rows: [] });
  await waitFor(async () => (await harness.snapshot()).status === "unavailable", "malformed partial page becomes unavailable");
  assert.equal(calls, empty ? 1 : 2, "malformed pages stop pagination");
  assert.equal(harness.warningCount(), 1);
  assert.match(harness.currentFooter().text, /统计暂不可用/);
  assert.deepEqual((await harness.snapshot()).sections, [], "partial counts are never presented as complete");
}

async function testEpochAndOlderRevisions(module) {
  const pendingTokens = [];
  const pendingContexts = [];
  let epoch = "epoch-1";
  const rows = [header(1, { state: "running" })];
  const harness = createHarness({
    readRows: () => page(epoch === "epoch-1" ? rows : [header(1, { state: "running", activeMs: 0 })], epoch),
    getTokenUsage: (_input, request) => {
      if (request === 1) return usage();
      const next = deferred();
      pendingTokens.push(next);
      return next.promise;
    },
    getContext: (_input, request) => {
      if (request === 1) return context();
      const next = deferred();
      pendingContexts.push(next);
      return next.promise;
    },
  });
  await start(module, harness, rows);
  harness.emitMetrics({ phase: "final", outputTokensPerSecond: 30, timeToFirstTokenMs: 120 });
  harness.emitMetrics({ phase: "streaming", outputTokensPerSecond: 40 });
  assert.match(harness.currentFooter().text, /≈40 tok\/s/);
  // These unresolved refreshes belong to the old log epoch.
  epoch = "epoch-2";
  harness.emitRows({ kind: "reset", logEpoch: epoch, revision: 10, rows: [] });
  await waitFor(async () => (await harness.snapshot()).status === "ready", "new epoch loaded");
  let snapshot = await harness.snapshot();
  assert.equal(detail(snapshot, "session", "会话合计").value, "—");
  assert.equal(detail(snapshot, "turn", "生成速度").value, "—");
  assert.equal(detail(snapshot, "turn", "首段内容等待").value, "—");
  assert.equal(snapshot.contextPercent, null);
  const requests = [harness.tokenRequests(), harness.contextRequests(), harness.reads.length];
  for (const event of [
    { kind: "rows", upserted: [header(99)] },
    { kind: "reset", rows: [header(99)] },
    { kind: "stale" },
  ]) harness.emitRows({ ...event, logEpoch: epoch, revision: 9 });
  assert.deepEqual([harness.tokenRequests(), harness.contextRequests(), harness.reads.length], requests);
  assert.equal(detail(await harness.snapshot(), "tools", "会话轮次").value, "1", "old revisions cannot add or replace new-epoch rows");
  // Resolving old requests must not restore old usage. New-epoch requests remain pending.
  assert.equal(pendingTokens.length, 2);
  assert.equal(pendingContexts.length, 2);
  pendingTokens[0].resolve(usage({ totalTokens: 999999 }));
  pendingContexts[0].resolve(context({ providerContextTokens: 999999 }));
  await settle();
  snapshot = await harness.snapshot();
  assert.equal(snapshot.contextPercent, null);
  assert.equal(detail(snapshot, "session", "会话合计").value, "—");
  assert.equal(detail(snapshot, "turn", "生成速度").value, "—");
  pendingTokens[1].resolve(usage({ totalTokens: 2222 }));
  pendingContexts[1].resolve(context({ providerContextTokens: 1000 }));
  await waitFor(async () => detail(await harness.snapshot(), "session", "会话合计").detail === "2,222 tokens", "new epoch usage accepted");
  assert.equal(detail(await harness.snapshot(), "turn", "生成速度").value, "—");
  harness.emitRows({ kind: "rows", logEpoch: epoch, revision: 11, upserted: [header(1)] });
  assert.equal(detail(await harness.snapshot(), "turn", "生成速度").value, "—", "a reused turn ID cannot restore the previous epoch's completed speed");
  assert.equal(detail(await harness.snapshot(), "turn", "首段内容等待").value, "—");
}

async function testLateCallbacksAfterDeactivate(module) {
  const history = deferred();
  const token = deferred();
  const composition = deferred();
  const harness = createHarness({ readRows: () => history.promise,
    getTokenUsage: () => token.promise, getContext: () => composition.promise });
  await module.activate(harness.ctx);
  await waitFor(() => harness.subscriptions.length === 1, "rows subscription");
  harness.emitRows({ kind: "reset", logEpoch: "epoch-1", revision: 1, rows: [] });
  await harness.command("open-statistics");
  await module.deactivate();
  const footer = { ...harness.currentFooter() };
  const notifications = harness.notifications.length;
  history.resolve(page([header(1)]));
  token.resolve(usage());
  composition.resolve(context());
  harness.emitRows({ kind: "rows", logEpoch: "epoch-1", revision: 2, upserted: [header(2)] });
  harness.emitRowsError(new Error("late error"));
  harness.emitMetrics({ phase: "final", outputTokensPerSecond: 100 });
  await settle();
  assert.deepEqual(harness.currentFooter(), footer, "late callbacks cannot republish cleared footer");
  assert.equal(harness.notifications.length, notifications);
  assert.equal(harness.warningCount(), 0);
  assert.equal((await harness.snapshot()).status, "closed");
  assert.ok(harness.subscriptions.every((subscription) => subscription.disposed));

  const visible = deferred();
  const environment = deferred();
  const startup = createHarness({ visibleSessions: visible.promise, environment: environment.promise });
  await module.activate(startup.ctx);
  await module.deactivate();
  visible.resolve([{ sessionId, focused: true }]);
  environment.resolve({ locale: "en-US" });
  await settle();
  assert.equal(startup.slots.size, 0, "late startup responses cannot create sessions");
  assert.equal(startup.subscriptions.length, 0);
}

const module = await import(pathToFileURL(join(root, "dist/extension.js")).href);
const tests = [testDisplayAndScopedView, testRefreshRetriesHistory, testEmptyLoadingAndClosedView,
  testCompletionWithoutMetrics, testConcurrentRefresh, testPaginatedHistory,
  (extension) => testMalformedHistory(extension, true),
  (extension) => testMalformedHistory(extension, false), testEpochAndOlderRevisions,
  testLateCallbacksAfterDeactivate];
for (const test of tests) {
  try { await test(module); }
  finally { await module.deactivate(); }
}
console.log(`smoke: ${tests.length} display, scoped-view, history, refresh and lifecycle scenarios passed`);
