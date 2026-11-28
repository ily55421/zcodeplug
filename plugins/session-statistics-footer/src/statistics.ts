import type { ExtensionCapabilityOutput, GenerationMetrics } from "@zcode-dev/plugin-api";
import type { SessionRow } from "@zcode-dev/plugin-api/sessions";
import type { TurnHeaderRow } from "@zcode-dev/plugin-api/protocol-v4";

export type StatisticsSource = {
  rows: Map<number, SessionRow>;
  tokenUsage: ExtensionCapabilityOutput<"sessions.getTokenUsage"> | null;
  contextUsage: ExtensionCapabilityOutput<"context.get">;
  lastAccurateTps: number | null;
  streamingTps: number | null;
  metricsTurnId: string | null;
  lastGeneration: GenerationMetrics | null;
};

type DetailRow = { label: string; value: string; detail?: string };
export const STATE_URI = "ui://session-statistics-footer/state";

function finite(value: number | undefined | null): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function latestTurnHeaders(rows: Iterable<SessionRow>): TurnHeaderRow[] {
  const headers = new Map<string, TurnHeaderRow>();
  for (const row of rows) {
    if (row.kind !== "turnHeader") continue;
    const previous = headers.get(row.turnId);
    if (!previous || row.rowId >= previous.rowId) headers.set(row.turnId, row);
  }
  return [...headers.values()].sort((a, b) => a.rowId - b.rowId);
}

export function summarizeRows(state: Pick<StatisticsSource, "rows">, now: number) {
  const headers = latestTurnHeaders(state.rows.values());
  const calls = new Map<string, Extract<SessionRow, { kind: "toolCall" }>>();
  for (const row of state.rows.values()) {
    if (row.kind !== "toolCall" || !row.toolCallId) continue;
    const previous = calls.get(row.toolCallId);
    if (!previous || row.rowId >= previous.rowId) calls.set(row.toolCallId, row);
  }
  let durationEstimated = false;
  let durationMissing = 0;
  const totalMs = headers.reduce((total, row) => {
    // Do not extrapolate authoritative work time across approval/input waits.
    const activeMs = finite(row.activeMs);
    if (activeMs !== null) return total + activeMs;
    const start = finite(row.startedAt);
    const end = row.state === "running" ? now : finite(row.endedAt);
    if (start === null || end === null) {
      durationMissing += 1;
      return total;
    }
    durationEstimated = true;
    return total + Math.max(0, end - start);
  }, 0);
  const timing = (key: "modelDurationMs" | "toolDurationMs" | "otherDurationMs") => {
    const values = headers.map((row) => finite(row[key])).filter((value) => value !== null);
    return { ms: values.reduce((sum, value) => sum + value, 0), covered: values.length };
  };
  return {
    turns: headers.length,
    tools: calls.size,
    toolKinds: new Set([...calls.values()].map((row) => row.toolName).filter(Boolean)).size,
    steps: headers.length + calls.size,
    totalMs,
    durationEstimated,
    durationMissing,
    running: headers.some((row) => row.state === "running"),
    latest: headers.at(-1),
    model: timing("modelDurationMs"),
    tool: timing("toolDurationMs"),
    other: timing("otherDurationMs"),
  };
}

export function compactNumber(value: number): string {
  const scale = value >= 1e9 ? 1e9 : value >= 1e6 ? 1e6 : value >= 1e3 ? 1e3 : 1;
  const suffix = scale === 1e9 ? "B" : scale === 1e6 ? "M" : scale === 1e3 ? "K" : "";
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: scale === 1 ? 0 : 2, useGrouping: false }).format(value / scale)}${suffix}`;
}

export function durationText(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m ${seconds % 60}s`;
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

function limited(value: string, length: number): string {
  return value.length <= length ? value : `${value.slice(0, length - 1).trimEnd()}…`;
}

export function statisticsSnapshot(
  state: StatisticsSource | undefined,
  sessionId: string,
  status: "ready" | "loading" | "unavailable" | "closed",
  locale: string,
  now = Date.now(),
) {
  const zh = locale.startsWith("zh");
  const t = (cn: string, en: string) => zh ? cn : en;
  const exact = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
  const percent = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
  const base = { sessionId, status, locale, stateUri: STATE_URI, updatedAt: now };
  if (!state || status !== "ready") {
    const message = status === "loading" ? t("统计加载中…", "Loading session stats…")
      : status === "closed" ? t("会话已离开当前界面", "Session is no longer visible")
        : t("统计暂不可用", "Statistics unavailable");
    return { ...base, headline: message, remainingPercent: null, contextPercent: null, sections: [], notes: [] as string[], footer: { text: message, tooltip: message } };
  }
  const rows = summarizeRows(state, now);
  const usage = state.tokenUsage;
  const context = state.contextUsage;
  const providerTokens = finite(context?.providerContextTokens);
  const used = providerTokens ?? finite(context?.estimatedTokens);
  const window = finite(context?.model.contextWindow);
  const estimated = used !== null && providerTokens === null;
  const prefix = estimated ? "≈" : "";
  const contextPercent = used !== null && window !== null && window > 0 ? used / window * 100 : null;
  const remaining = used !== null && window !== null && window > 0 ? Math.max(0, window - used) : null;
  const remainingPercent = contextPercent === null ? null : Math.max(0, 100 - contextPercent);
  const headline = remaining === null ? t("上下文不可用", "Context unavailable")
    : t(`剩余 ${prefix}${compactNumber(remaining)} tokens`, `${prefix}${compactNumber(remaining)} tokens remaining`);
  const currentMetrics = state.metricsTurnId === rows.latest?.turnId;
  const streaming = rows.running && currentMetrics && finite(state.streamingTps) !== null;
  const speed = currentMetrics ? finite(streaming ? state.streamingTps : state.lastAccurateTps) : null;
  const speedText = speed === null ? "—" : `${streaming ? "≈" : ""}${percent(speed)} tokens/s`;
  const source = providerTokens !== null ? t("服务商报告（最近请求）", "Provider usage (last request)")
    : context?.phase === "draft-preview" ? t("当前草稿 · 字符估算", "Draft preview · character estimate")
      : t("最近请求 · 字符估算", "Last request · character estimate");
  const tokenRow = (label: string, value: number | undefined): DetailRow => ({
    label, value: value === undefined ? "—" : compactNumber(value),
    ...(value === undefined ? {} : { detail: `${exact(value)} tokens` }),
  });
  const notes = [
    t("≈ 表示估算；K/M 为十进制缩写，下方保留精确整数。", "≈ marks estimates; K/M use decimal units. Exact integers appear below."),
    t("会话合计直接使用宿主返回值，不重复累加输出、推理或缓存。输入是宿主的增量统计，缓存字段并非完整请求口径，因此不推算缓存命中率。", "Session totals come from the host, without adding output, reasoning or cache again. Input is incremental and cache fields have different coverage, so a cache hit rate cannot be derived."),
    t("本轮总量、费用、网络耗时未由插件 API 提供；缺失值显示 —。", "Per-turn totals, costs and network duration are not exposed by the plugin API; unavailable values show —."),
    t("工时优先使用 activeMs，运行中不外推等待时间；缺失时才用墙钟估算。模型与工具耗时可能重叠，不显示误导性的占比。", "Work time prefers activeMs without extrapolating waits; wall time is only a fallback estimate. Model and tool durations may overlap, so no percentage breakdown is inferred."),
  ];
  const workTime = rows.durationMissing > 0 ? `${durationText(rows.totalMs)} + ?`
    : `${rows.durationEstimated ? "≈" : ""}${durationText(rows.totalMs)}`;
  const timingRow = (label: string, data: { ms: number; covered: number }): DetailRow => ({
    label,
    value: data.covered === 0 ? "—" : `${data.covered < rows.turns ? "≥" : ""}${durationText(data.ms)}`,
    detail: data.covered === 0 ? t("宿主未提供此项", "Not provided by the host")
      : `${exact(data.ms)} ms · ${t(`覆盖 ${data.covered}/${rows.turns} 轮`, `${data.covered}/${rows.turns} turns covered`)}`,
  });
  const schemas = context?.categories?.filter((category) => ["system_tool_schemas", "mcp_tool_schemas", "app_tool_schemas", "deferred_tool_schemas"].includes(category.id));
  const schemaTokens = schemas?.length ? schemas.reduce((sum, category) => sum + category.tokens, 0) : null;
  const sections: { id: string; rows: DetailRow[] }[] = [
    { id: "context", rows: [{ label: t("上下文窗口", "Context window"),
      value: used === null ? "—" : `${prefix}${compactNumber(used)} / ${window ? compactNumber(window) : "—"} tokens${contextPercent === null ? "" : ` · ${percent(contextPercent)}%`}`,
      detail: used === null ? t("等待宿主上下文数据", "Waiting for host context data")
        : `${exact(used)} / ${window ? exact(window) : "—"} tokens · ${source}`,
    }] },
    { id: "turn", rows: [
      { label: t("本轮合计", "Current turn total"), value: "—", detail: t("API 未提供按轮输入与缓存用量", "Per-turn input and cache usage are not exposed") },
      tokenRow(t("本轮输出", "Current turn output"), rows.latest?.outputTokens),
      { label: t("生成速度", "Generation speed"), value: speedText, detail: streaming ? t("当前请求 · 流式估算", "Current request · streaming estimate") : t("最近完成请求 · 不含首段内容等待", "Last completed request · excludes wait for first content") },
      { label: t("首段内容等待", "Time to first content"), value: currentMetrics && !streaming && state.lastGeneration?.timeToFirstTokenMs !== undefined ? `${exact(state.lastGeneration.timeToFirstTokenMs)} ms` : "—" },
    ] },
    { id: "session", rows: [
      tokenRow(t("会话合计", "Session total"), usage?.totalTokens),
      { label: t("本轮费用", "Current turn cost"), value: "—" },
      { label: t("会话累计费用", "Session cost"), value: "—" },
      { label: t("会话工时", "Session work time"), value: workTime, detail: `${exact(rows.totalMs)} ms${rows.durationMissing ? t(` · ${rows.durationMissing} 轮缺失`, ` · ${rows.durationMissing} turns unavailable`) : ""}` },
    ] },
    { id: "timing", rows: [
      { label: t("网络请求耗时", "Network duration"), value: "—" },
      timingRow(t("模型请求耗时", "Model request duration"), rows.model),
      timingRow(t("工具调用耗时", "Tool duration"), rows.tool),
      timingRow(t("其他工时", "Other work time"), rows.other),
    ] },
    { id: "usage", rows: [
      tokenRow(t("输入（宿主增量）", "Input (host incremental)"), usage?.inputTokens),
      tokenRow(t("输出", "Output"), usage?.outputTokens),
      tokenRow(t("推理", "Reasoning"), usage?.reasoningTokens),
      tokenRow(t("缓存读取（宿主口径）", "Cache read (host scope)"), usage?.cacheReadTokens),
      tokenRow(t("缓存写入（宿主口径）", "Cache write (host scope)"), usage?.cacheCreationTokens),
      { label: t("缓存命中率", "Cache hit rate"), value: "—", detail: t("输入与缓存覆盖范围不同，无法准确计算", "Input and cache have different coverage") },
    ] },
    { id: "tools", rows: [
      { label: t("工具使用", "Tools used"), value: t(`${exact(rows.toolKinds)} 种工具 · ${exact(rows.tools)} 次调用`, `${exact(rows.toolKinds)} tools · ${exact(rows.tools)} calls`) },
      { label: t("工具定义上下文", "Tool schema context"), value: schemaTokens === null ? "—" : `≈${compactNumber(schemaTokens)} tokens`, ...(schemaTokens === null ? {} : { detail: `${exact(schemaTokens)} tokens · ${t("字符估算，不含工具结果", "Character estimate; excludes tool results")}` }) },
      { label: t("会话轮次", "Turns"), value: exact(rows.turns) },
      { label: t("模型请求 / 错误", "Model requests / errors"), value: usage ? `${exact(usage.modelRequestCount)} / ${exact(usage.modelErrorCount)}` : "—" },
    ] },
  ];
  const contextText = used === null ? t("上下文 —", "Context —") : `${t("上下文", "Ctx")} ${prefix}${compactNumber(used)}/${window ? compactNumber(window) : "—"}${contextPercent === null ? "" : ` (${percent(contextPercent)}%)`}`;
  const footer = {
    text: limited([contextText, `${t("累计", "Total")} ${usage ? compactNumber(usage.totalTokens) : "—"}`, speedText === "—" ? "— tok/s" : speedText.replace("tokens/s", "tok/s"), workTime, `${rows.turns}${t("轮", " turns")} · ${rows.tools}${t("次工具", " calls")}`].join(" · "), 160),
    tooltip: limited([t("点击查看会话统计明细", "Click for session statistics"), used === null ? t("上下文不可用", "Context unavailable") : `${t("上下文", "Context")} ${exact(used)}/${window ? exact(window) : "—"} (${source})`, usage ? `${t("会话合计", "Session total")} ${exact(usage.totalTokens)} tokens` : t("用量不可用", "Usage unavailable")].join("\n"), 200),
  };
  return { ...base, headline, remainingPercent, contextPercent, sections, notes, footer };
}
