import assert from "node:assert/strict";
import { compactNumber, durationText, latestTurnHeaders, statisticsSnapshot, summarizeRows, STATE_URI } from "../dist/statistics.js";

const now = 60000;
const header = (rowId = 1, extra = {}) => ({
  kind: "turnHeader", rowId, turnId: `turn-${rowId}`, state: "completed", activeMs: 1000, ...extra,
});
const call = (rowId, toolCallId, toolName) => ({ kind: "toolCall", rowId, toolCallId, toolName });
const usage = (extra = {}) => ({
  inputTokens: 1000, outputTokens: 200, reasoningTokens: 50, cacheReadTokens: 100,
  cacheCreationTokens: 25, totalTokens: 1200, modelRequestCount: 7,
  modelErrorCount: 2, inputBaselineBySource: {}, ...extra,
});
const context = (extra = {}) => ({
  phase: "request", tokenMethod: "estimated", estimatedTokens: 195000,
  model: { contextWindow: 1050000 }, categories: [], ...extra,
});
const source = (extra = {}) => ({
  rows: new Map([[1, header()]]), tokenUsage: usage(), contextUsage: context(),
  lastAccurateTps: null, streamingTps: null, metricsTurnId: null, lastGeneration: null, ...extra,
});
const snapshot = (state = source(), locale = "en-US") => statisticsSnapshot(state, "pure-session", "ready", locale, now);
function detail(result, sectionId, label) {
  const row = result.sections.find((section) => section.id === sectionId)?.rows.find((entry) => entry.label === label);
  assert.ok(row, `missing ${sectionId}/${label}`);
  return row;
}
function rowsMap(rows) { return new Map(rows.map((row) => [row.rowId, row])); }

function testActiveTimeAndFallback() {
  const active = summarizeRows({ rows: rowsMap([
    header(1, { state: "running", startedAt: 1, activeMs: 1000 }),
    header(2, { startedAt: 1, endedAt: 50000, activeMs: 2000 }),
    header(3, { state: "running", startedAt: 1, activeMs: 0 }),
  ]) }, now);
  assert.equal(active.totalMs, 3000, "activeMs is authoritative even while running or zero");
  assert.equal(active.durationEstimated, false);
  assert.equal(active.durationMissing, 0);
  const fallback = source({ rows: rowsMap([
    header(1, { activeMs: undefined, startedAt: 1000, endedAt: 3000 }),
    header(2, { state: "running", activeMs: undefined, startedAt: 59000 }),
  ]) });
  assert.equal(summarizeRows(fallback, now).totalMs, 3000);
  assert.equal(summarizeRows(fallback, now).durationEstimated, true);
  assert.equal(detail(snapshot(fallback), "session", "Session work time").value, "≈3s");
  const missing = source({ rows: rowsMap([header(), header(2, { activeMs: undefined })]) });
  assert.equal(detail(snapshot(missing), "session", "Session work time").value, "1s + ?");
  assert.equal(detail(snapshot(missing), "session", "Session work time").detail, "1,000 ms · 1 turns unavailable");
}

function testDedupAndLatestRowId() {
  const rows = rowsMap([
    header(30, { turnId: "newest", outputTokens: 321, activeMs: 2000 }),
    header(10, { turnId: "older", activeMs: 1000 }),
    header(20, { turnId: "newest", outputTokens: 999, activeMs: 9000 }),
    call(45, "repeated-call", "write"),
    call(5, "repeated-call", "read"),
    call(6, "second-call", "write"),
  ]);
  assert.deepEqual(latestTurnHeaders(rows.values()).map((row) => row.rowId), [10, 30]);
  const summary = summarizeRows({ rows }, now);
  assert.equal(summary.turns, 2);
  assert.equal(summary.tools, 2);
  assert.equal(summary.toolKinds, 1, "latest version of a call supplies its name");
  assert.equal(summary.steps, 4);
  assert.equal(summary.totalMs, 3000);
  assert.equal(summary.latest.rowId, 30, "highest rowId wins independent of Map insertion order");
  assert.equal(detail(snapshot(source({ rows })), "turn", "Current turn output").detail, "321 tokens");
}

function testPartialTimingCoverage() {
  const result = snapshot(source({ rows: rowsMap([
    header(1, { modelDurationMs: 1200, toolDurationMs: 2500 }),
    header(2, { toolDurationMs: 0 }),
  ]) }));
  assert.deepEqual(detail(result, "timing", "Model request duration"), {
    label: "Model request duration", value: "≥1s", detail: "1,200 ms · 1/2 turns covered",
  });
  assert.equal(detail(result, "timing", "Tool duration").value, "2s");
  assert.equal(detail(result, "timing", "Tool duration").detail, "2,500 ms · 2/2 turns covered");
  assert.equal(detail(result, "timing", "Other work time").value, "—");
  assert.equal(detail(result, "timing", "Network duration").value, "—");
  for (const row of result.sections.find((section) => section.id === "timing").rows) {
    assert.doesNotMatch(`${row.value} ${row.detail ?? ""}`, /%/, "overlapping durations have coverage, never percentage shares");
  }
}

function testNumberAndDurationFormatting() {
  assert.equal(compactNumber(195000), "195K");
  assert.equal(compactNumber(1050000), "1.05M");
  assert.equal(compactNumber(855000), "855K");
  assert.equal(compactNumber(0), "0");
  assert.equal(compactNumber(999), "999");
  assert.equal(durationText(1800), "1s");
  assert.equal(durationText(2156000), "35m 56s");
  assert.equal(durationText(3601000), "1h 0m 1s");
}

function testContextRemainingAndExactIntegers() {
  const result = snapshot();
  assert.equal(result.sessionId, "pure-session");
  assert.equal(result.stateUri, STATE_URI);
  assert.equal(result.updatedAt, now);
  assert.equal(result.headline, "≈855K tokens remaining");
  assert.equal(result.contextPercent, 195000 / 1050000 * 100);
  assert.ok(Math.abs(result.remainingPercent - 81.4285714286) < 1e-8);
  assert.equal(detail(result, "context", "Context window").value, "≈195K / 1.05M tokens · 18.6%");
  assert.equal(detail(result, "context", "Context window").detail, "195,000 / 1,050,000 tokens · Last request · character estimate");
  assert.equal(detail(result, "session", "Session total").detail, "1,200 tokens");
  assert.match(result.footer.text, /^Ctx ≈195K\/1\.05M \(18\.6%\)/);
  const chinese = snapshot(source(), "zh-CN");
  assert.equal(chinese.headline, "剩余 ≈855K tokens");
  assert.match(chinese.footer.text, /^上下文 ≈195K\/1\.05M/);
  assert.match(detail(chinese, "context", "上下文窗口").detail, /195,000 \/ 1,050,000 tokens/);
}

function testProviderAndEstimateSources() {
  const provider = snapshot(source({ contextUsage: context({ providerContextTokens: 40000 }) }));
  assert.equal(detail(provider, "context", "Context window").value, "40K / 1.05M tokens · 3.8%");
  assert.match(detail(provider, "context", "Context window").detail, /Provider usage \(last request\)/);
  assert.doesNotMatch(provider.headline, /≈/);
  const draft = snapshot(source({ contextUsage: context({ phase: "draft-preview" }) }));
  assert.match(detail(draft, "context", "Context window").detail, /Draft preview · character estimate/);
  assert.match(draft.headline, /≈/);
  const overlimit = snapshot(source({ contextUsage: context({ providerContextTokens: 2100000 }) }));
  assert.equal(overlimit.contextPercent, 200, "usage percentage is not clamped to the window");
  assert.equal(overlimit.remainingPercent, 0);
  assert.equal(overlimit.headline, "0 tokens remaining");
  assert.equal(detail(overlimit, "context", "Context window").value, "2.1M / 1.05M tokens · 200%");
}

function testUnknownDistinctFromZero() {
  const missing = snapshot(source({ tokenUsage: null, contextUsage: null }));
  assert.equal(missing.headline, "Context unavailable");
  assert.equal(missing.contextPercent, null);
  assert.equal(missing.remainingPercent, null);
  assert.equal(detail(missing, "context", "Context window").value, "—");
  assert.equal(detail(missing, "session", "Session total").value, "—");
  assert.equal(detail(missing, "usage", "Input (host incremental)").value, "—");
  assert.equal(detail(missing, "tools", "Model requests / errors").value, "—");
  assert.equal(detail(missing, "tools", "Tool schema context").value, "—");
  assert.match(missing.footer.text, /^Context — · Total —/);
  const zero = snapshot(source({
    tokenUsage: usage({ inputTokens: 0, outputTokens: 0, totalTokens: 0, reasoningTokens: 0,
      cacheReadTokens: 0, cacheCreationTokens: 0, modelRequestCount: 0, modelErrorCount: 0 }),
    contextUsage: context({ providerContextTokens: 0 }),
  }));
  assert.equal(zero.contextPercent, 0);
  assert.equal(zero.remainingPercent, 100);
  assert.equal(zero.headline, "1.05M tokens remaining");
  assert.equal(detail(zero, "session", "Session total").detail, "0 tokens");
  assert.equal(detail(zero, "tools", "Model requests / errors").value, "0 / 0");
  assert.equal(detail(zero, "context", "Context window").value, "0 / 1.05M tokens · 0%");
  const noWindow = snapshot(source({ contextUsage: context({ model: {} }) }));
  assert.equal(noWindow.contextPercent, null);
  assert.equal(noWindow.remainingPercent, null);
  assert.equal(noWindow.headline, "Context unavailable");
  assert.match(detail(noWindow, "context", "Context window").detail, /195,000 \/ — tokens/);
  const noUsage = snapshot(source({ contextUsage: context({ estimatedTokens: undefined }) }));
  assert.equal(detail(noUsage, "context", "Context window").value, "—");
  assert.equal(noUsage.contextPercent, null);
}

function testTotalsCacheAndRequestCounts() {
  const result = snapshot();
  assert.equal(detail(result, "session", "Session total").value, "1.2K", "do not add reasoning, output or cache to host total");
  for (const [label, count] of [["Input (host incremental)", 1000], ["Output", 200],
    ["Reasoning", 50], ["Cache read (host scope)", 100], ["Cache write (host scope)", 25]]) {
    assert.equal(detail(result, "usage", label).detail, `${count.toLocaleString("en-US")} tokens`);
  }
  assert.deepEqual(detail(result, "usage", "Cache hit rate"), {
    label: "Cache hit rate", value: "—", detail: "Input and cache have different coverage",
  });
  assert.equal(detail(result, "tools", "Turns").value, "1");
  assert.equal(detail(result, "tools", "Model requests / errors").value, "7 / 2", "model requests are not turns or tool calls");
}

function testTurnOutputOnlyAndMissingFields() {
  const result = snapshot(source({ rows: rowsMap([header(1, { outputTokens: 456 })]) }));
  assert.equal(detail(result, "turn", "Current turn output").detail, "456 tokens");
  assert.equal(detail(result, "turn", "Current turn total").value, "—");
  assert.match(detail(result, "turn", "Current turn total").detail, /not exposed/);
  assert.equal(detail(result, "session", "Current turn cost").value, "—");
  assert.equal(detail(result, "session", "Session cost").value, "—");
  assert.equal(detail(snapshot(), "turn", "Current turn output").value, "—");
  assert.equal(detail(snapshot(), "turn", "Generation speed").value, "—");
  assert.equal(detail(snapshot(), "turn", "Time to first content").value, "—");
}

function testToolSchemaCategories() {
  const result = snapshot(source({ contextUsage: context({ categories: [
    { id: "system_tool_schemas", tokens: 1000 }, { id: "mcp_tool_schemas", tokens: 2000 },
    { id: "app_tool_schemas", tokens: 3000 }, { id: "deferred_tool_schemas", tokens: 4000 },
    { id: "tool_results", tokens: 900000 },
  ] }) }));
  assert.equal(detail(result, "tools", "Tool schema context").value, "≈10K tokens");
  assert.equal(detail(result, "tools", "Tool schema context").detail, "10,000 tokens · Character estimate; excludes tool results");
}

function testNonReadyStates() {
  for (const [status, headline] of [["loading", "Loading session stats…"],
    ["unavailable", "Statistics unavailable"], ["closed", "Session is no longer visible"]]) {
    const result = statisticsSnapshot(undefined, "pure-session", status, "en-US", now);
    assert.equal(result.status, status);
    assert.equal(result.headline, headline);
    assert.equal(result.contextPercent, null);
    assert.equal(result.remainingPercent, null);
    assert.deepEqual(result.sections, []);
    assert.equal(result.footer.text, headline);
  }
}

const tests = [testActiveTimeAndFallback, testDedupAndLatestRowId, testPartialTimingCoverage,
  testNumberAndDurationFormatting, testContextRemainingAndExactIntegers, testProviderAndEstimateSources,
  testUnknownDistinctFromZero, testTotalsCacheAndRequestCounts, testTurnOutputOnlyAndMissingFields,
  testToolSchemaCategories, testNonReadyStates];
for (const test of tests) test();
console.log(`statistics: ${tests.length} pure aggregation, context, usage and formatting scenarios passed`);
