import type {
  Disposable,
  ExtensionCapabilityOutput,
  ExtensionContext,
  ExtensionModule,
  GenerationMetrics,
  ViewInstance,
  WorkbenchSession,
} from "@zcode-dev/plugin-api";
import type {
  SessionReadRowsResult,
  SessionRow,
  SessionRowsEvent,
} from "@zcode-dev/plugin-api/sessions";
import { latestTurnHeaders, statisticsSnapshot, STATE_URI } from "./statistics.js";

type TokenUsage = ExtensionCapabilityOutput<"sessions.getTokenUsage"> | null;
type ContextUsage = NonNullable<ExtensionCapabilityOutput<"context.get">> | null;

const FOOTER_ITEM_ID = "session-statistics";
const ROW_PAGE_LIMIT = 200;
const READ_ROWS_MAX_PAGES = 100_000;

type RowsStatus = "loading" | "unavailable";

type SessionStats = {
  workbench: WorkbenchSession;
  rows: Map<number, SessionRow>;
  pendingUpserts: Map<number, SessionRow> | null;
  logEpoch: string | null;
  revision: number;
  rebuildId: number;
  rowsSubscriptionId: number;
  tokenRequestId: number;
  contextRequestId: number;
  tokenUsage: TokenUsage;
  contextUsage: ContextUsage;
  rowsSnapshotReady: boolean;
  rowsStatus: RowsStatus;
  lastAccurateTps: number | null;
  streamingTps: number | null;
  rowsSubscription: Disposable | null;
  metricsTurnId: string | null;
  lastGeneration: GenerationMetrics | null;
  tokenRefreshing: boolean;
  tokenRefreshQueued: boolean;
};

let shutdown: (() => void) | null = null;

function isCurrent(
  alive: boolean,
  state: SessionStats,
  sessions: Map<string, SessionStats>,
): boolean {
  return alive && sessions.get(state.workbench.sessionId) === state;
}

function sanitizeErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" && /^[a-zA-Z0-9._:-]{1,80}$/.test(code) ? code : undefined;
}

function hasRunningTurn(state: SessionStats): boolean {
  return latestTurnHeaders(state.rows.values()).some((row) => row.state === "running");
}

function footerStatusValue(status: RowsStatus, locale: string): { text: string; tooltip: string } {
  if (locale.startsWith("zh")) {
      return status === "loading"
      ? { text: "统计加载中…", tooltip: "正在读取并汇总会话历史。" }
      : { text: "统计暂不可用 · 点击刷新", tooltip: "会话统计不可用；点击重试读取历史并恢复订阅。" };

  }
    return status === "loading"
      ? { text: "Loading session stats…", tooltip: "Reading and summarizing session history." }
      : { text: "Stats unavailable · refresh", tooltip: "Session stats unavailable. Click to retry history and subscription." };
}

function clearFooter(ctx: ExtensionContext, sessionId: string): void {
  ctx.slots.update(FOOTER_ITEM_ID, { text: null, tooltip: null, visible: null }, { sessionId });
}

async function readAllRows(
  ctx: ExtensionContext,
  sessionId: string,
  expectedLogEpoch: string,
  isValid: () => boolean,
): Promise<Map<number, SessionRow> | null> {
  const rows = new Map<number, SessionRow>();
  let beforeRowId: number | undefined;
  for (let pageIndex = 0; pageIndex < READ_ROWS_MAX_PAGES; pageIndex += 1) {
    if (!isValid()) return null;
    const input = {
      sessionId,
      limit: ROW_PAGE_LIMIT,
      ...(beforeRowId === undefined ? {} : { beforeRowId }),
    };
    const page: SessionReadRowsResult = await ctx.sessions.readRows(input);
    if (!isValid() || page.logEpoch !== expectedLogEpoch) return null;
    for (const row of page.rows) rows.set(row.rowId, row);
    if (!page.hasMore) return rows;
    if (page.rows.length === 0) throw new Error("Empty partial history page");

    const nextBeforeRowId = page.rows[0]?.rowId;
    if (
      nextBeforeRowId === undefined ||
      (beforeRowId !== undefined && nextBeforeRowId >= beforeRowId)
    ) {
      throw new Error("History cursor did not advance");
    }
    beforeRowId = nextBeforeRowId;
  }
  throw new Error("History pagination limit exceeded");
}

export async function activate(ctx: ExtensionContext): Promise<void> {
  let alive = true;
  let locale = "en-US";
  let workbenchEventCount = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let timerSessionId: string | null = null;
  const sessions = new Map<string, SessionStats>();
  const disposables: Disposable[] = [];
  const views = new Set<ViewInstance>();

  const isCurrentState = (state: SessionStats) => isCurrent(alive, state, sessions);

  function publish(state: SessionStats, now = Date.now()): void {
    if (!isCurrentState(state)) return;
    const scope = { sessionId: state.workbench.sessionId };
    for (const view of views) {
      if (view.sessionId === state.workbench.sessionId) view.notify(STATE_URI);
    }
    if (!state.rowsSnapshotReady) {
      const value = footerStatusValue(state.rowsStatus, locale);
      ctx.slots.update(FOOTER_ITEM_ID, { ...value, visible: true }, scope);
      return;
    }
    const value = statisticsSnapshot(state, state.workbench.sessionId, "ready", locale, now).footer;
    ctx.slots.update(
      FOOTER_ITEM_ID,
      { text: value.text, tooltip: value.tooltip, visible: true },
      scope,
    );
  }

  function stopTimer(): void {
    if (timer !== null) clearInterval(timer);
    timer = null;
    timerSessionId = null;
  }

  function syncTimer(): void {
    const next = [...sessions.values()].find(
      (state) => state.workbench.focused && state.rowsSnapshotReady && hasRunningTurn(state),
    );
    const nextSessionId = next?.workbench.sessionId ?? null;
    if (nextSessionId === timerSessionId) return;
    stopTimer();
    if (!next) return;
    timerSessionId = nextSessionId;
    timer = setInterval(() => {
      const current = timerSessionId ? sessions.get(timerSessionId) : undefined;
      if (
        !current ||
        !current.workbench.focused ||
        !current.rowsSnapshotReady ||
        !hasRunningTurn(current)
      ) {
        stopTimer();
        return;
      }
      publish(current);
    }, 1000);
  }

  function refreshTokenUsage(state: SessionStats): void {
    if (state.tokenRefreshing) {
      state.tokenRefreshQueued = true;
      return;
    }
    state.tokenRefreshing = true;
    const requestId = ++state.tokenRequestId;
    void ctx.sessions
      .getTokenUsage({ sessionId: state.workbench.sessionId })
      .then((usage) => {
        if (!isCurrentState(state) || state.tokenRequestId !== requestId) return;
        state.tokenUsage = usage;
        publish(state);
      })
      .catch(() => {
        if (!isCurrentState(state) || state.tokenRequestId !== requestId) return;
        state.tokenUsage = null;
        publish(state);
      })
      .finally(() => {
        if (!isCurrentState(state) || state.tokenRequestId !== requestId) return;
        state.tokenRefreshing = false;
        if (state.tokenRefreshQueued) {
          state.tokenRefreshQueued = false;
          refreshTokenUsage(state);
        }
      });
  }

  function refreshContext(state: SessionStats): void {
    const requestId = ++state.contextRequestId;
    void ctx.context
      .get({ sessionId: state.workbench.sessionId })
      .then((composition) => {
        if (!isCurrentState(state) || state.contextRequestId !== requestId) return;
        state.contextUsage = composition;
        publish(state);
      })
      .catch(() => {
        if (!isCurrentState(state) || state.contextRequestId !== requestId) return;
        state.contextUsage = null;
        publish(state);
      });
  }

  function rebuildHistory(state: SessionStats): void {
    const rebuildId = ++state.rebuildId;
    const logEpoch = state.logEpoch;
    if (!logEpoch) return;
    const pending = new Map<number, SessionRow>();
    state.pendingUpserts = pending;
    state.rowsSnapshotReady = false;
    state.rowsStatus = "loading";
    publish(state);
    const isValid = () =>
      isCurrentState(state) && state.rebuildId === rebuildId && state.logEpoch === logEpoch;

    void readAllRows(ctx, state.workbench.sessionId, logEpoch, isValid)
      .then((rows) => {
        if (!isValid() || state.pendingUpserts !== pending) return;
        if (!rows) {
          state.pendingUpserts = null;
          state.rowsSnapshotReady = false;
          state.rowsStatus = "unavailable";
          publish(state);
          syncTimer();
          return;
        }
        for (const [rowId, row] of pending) rows.set(rowId, row);
        state.rows = rows;
        state.pendingUpserts = null;
        state.rowsSnapshotReady = true;
        publish(state);
        syncTimer();
      })
      .catch((error: unknown) => {
        if (!isValid() || state.pendingUpserts !== pending) return;
        state.pendingUpserts = null;
        state.rowsSnapshotReady = false;
        state.rowsStatus = "unavailable";
        publish(state);
        ctx.log.warn("session statistics rows refresh failed", {
          code: sanitizeErrorCode(error) ?? "unavailable",
        });
        syncTimer();
      });
  }

  function subscribeRows(state: SessionStats): boolean {
    if (state.rowsSubscription) return true;
    const subscriptionId = ++state.rowsSubscriptionId;
    let ended = false;
    let subscription: Disposable | null = null;

    try {
      subscription = ctx.sessions.onDidChangeRows(
        { sessionId: state.workbench.sessionId },
        (event) => {
          if (state.rowsSubscriptionId === subscriptionId) applyRowsEvent(state, event);
        },
        (error) => {
          if (!isCurrentState(state) || state.rowsSubscriptionId !== subscriptionId) return;
          ended = true;
          const endedSubscription = state.rowsSubscription;
          state.rowsSubscription = null;
          state.rowsSubscriptionId += 1;
          endedSubscription?.dispose();
          state.rebuildId += 1;
          state.pendingUpserts = null;
          state.rowsSnapshotReady = false;
          state.rowsStatus = "unavailable";
          publish(state);
          ctx.log.warn("session statistics rows subscription ended", {
            code: sanitizeErrorCode(error) ?? "unavailable",
          });
          syncTimer();
        },
      );
    } catch (error) {
      if (isCurrentState(state) && state.rowsSubscriptionId === subscriptionId) {
        state.rowsSubscriptionId += 1;
        state.rebuildId += 1;
        state.pendingUpserts = null;
        state.rowsSnapshotReady = false;
        state.rowsStatus = "unavailable";
        publish(state);
        ctx.log.warn("session statistics rows subscription failed", {
          code: sanitizeErrorCode(error) ?? "unavailable",
        });
        syncTimer();
      }
      return false;
    }

    if (ended || !isCurrentState(state) || state.rowsSubscriptionId !== subscriptionId) {
      subscription.dispose();
      return false;
    }
    state.rowsSubscription = subscription;
    return true;
  }

  function applyRowsEvent(state: SessionStats, event: SessionRowsEvent): void {
    if (!isCurrentState(state)) return;
    if (event.kind === "reset") {
      if (state.logEpoch === event.logEpoch && event.revision < state.revision) return;
      if (state.logEpoch !== event.logEpoch) resetUsage(state);
      state.logEpoch = event.logEpoch;
      state.revision = event.revision;
      state.rows = new Map(event.rows.map((row) => [row.rowId, row]));
      state.rowsSnapshotReady = false;
      state.rowsStatus = "loading";
      publish(state);
      rebuildHistory(state);
      refreshTokenUsage(state);
      refreshContext(state);
      syncTimer();
      return;
    }

    if (state.logEpoch === event.logEpoch && event.revision < state.revision) return;
    if (state.logEpoch !== event.logEpoch) {
      resetUsage(state);
      state.rows = new Map();
      state.logEpoch = event.logEpoch;
      state.revision = event.revision;
      state.rowsSnapshotReady = false;
      state.rowsStatus = "loading";
      publish(state);
      rebuildHistory(state);
      if (event.kind === "rows") {
        for (const row of event.upserted) state.pendingUpserts?.set(row.rowId, row);
      }
      refreshTokenUsage(state);
      refreshContext(state);
      syncTimer();
      return;
    }
    state.revision = event.revision;
    if (event.kind === "stale") {
      state.rowsSnapshotReady = false;
      state.rowsStatus = "loading";
      publish(state);
      rebuildHistory(state);
      refreshTokenUsage(state);
      refreshContext(state);
      syncTimer();
      return;
    }

    const usageChanged = event.upserted.some((row) => {
      if (row.kind !== "turnHeader") return false;
      const previous = state.rows.get(row.rowId);
      return previous?.kind !== "turnHeader" || previous.state !== row.state || previous.outputTokens !== row.outputTokens;
    });
    for (const row of event.upserted) {
      state.rows.set(row.rowId, row);
      state.pendingUpserts?.set(row.rowId, row);
    }
    const latest = latestTurnHeaders(state.rows.values()).at(-1);
    if (state.metricsTurnId && state.metricsTurnId !== latest?.turnId) {
      state.streamingTps = null;
      state.lastAccurateTps = null;
      state.lastGeneration = null;
      state.metricsTurnId = null;
    }
    if (usageChanged) {
      refreshTokenUsage(state);
      refreshContext(state);
    }
    publish(state);
    syncTimer();
  }

  function resetUsage(state: SessionStats): void {
    state.tokenRequestId += 1;
    state.contextRequestId += 1;
    state.tokenRefreshing = false;
    state.tokenRefreshQueued = false;
    state.tokenUsage = null;
    state.contextUsage = null;
    state.metricsTurnId = null;
    state.lastGeneration = null;
    state.streamingTps = null;
    state.lastAccurateTps = null;
  }

  function disposeSession(sessionId: string, state: SessionStats): void {
    state.rebuildId += 1;
    state.rowsSubscriptionId += 1;
    state.tokenRequestId += 1;
    state.contextRequestId += 1;
    state.pendingUpserts = null;
    const subscription = state.rowsSubscription;
    state.rowsSubscription = null;
    subscription?.dispose();
    clearFooter(ctx, sessionId);
    for (const view of views) if (view.sessionId === sessionId) view.notify(STATE_URI);
  }

  function applyWorkbenchReport(workbenchSessions: readonly WorkbenchSession[]): void {
    const unique = new Map<string, WorkbenchSession>();
    for (const session of workbenchSessions) {
      const previous = unique.get(session.sessionId);
      unique.set(session.sessionId, {
        ...session,
        focused: session.focused || previous?.focused === true,
      });
    }

    for (const [sessionId, state] of sessions) {
      if (unique.has(sessionId)) continue;
      sessions.delete(sessionId);
      disposeSession(sessionId, state);
    }

    for (const session of unique.values()) {
      const existing = sessions.get(session.sessionId);
      if (existing) {
        existing.workbench = session;
        publish(existing);
        continue;
      }
      const state: SessionStats = {
        workbench: session,
        rows: new Map(),
        pendingUpserts: null,
        logEpoch: null,
        revision: -1,
        rebuildId: 0,
        rowsSubscriptionId: 0,
        tokenRequestId: 0,
        contextRequestId: 0,
        tokenUsage: null,
        contextUsage: null,
        rowsSnapshotReady: false,
        rowsStatus: "loading",
        lastAccurateTps: null,
        streamingTps: null,
        rowsSubscription: null,
        metricsTurnId: null,
        lastGeneration: null,
        tokenRefreshing: false,
        tokenRefreshQueued: false,
      };
      sessions.set(session.sessionId, state);
      publish(state);
      subscribeRows(state);
    }
    syncTimer();
  }

  function refresh(state: SessionStats): void {
    if (!state.rowsSubscription) {
      state.rowsStatus = "loading";
      state.rowsSnapshotReady = false;
      publish(state);
      subscribeRows(state);
    }
    if (!state.rowsSnapshotReady && state.logEpoch) rebuildHistory(state);
    refreshTokenUsage(state);
    refreshContext(state);
  }

  function snapshot(sessionId: string) {
    const state = sessions.get(sessionId);
    return statisticsSnapshot(state, sessionId,
      !state ? "closed" : state.rowsSnapshotReady ? "ready" : state.rowsStatus, locale);
  }

  disposables.push(
    ctx.views.register("statistics", {
      entry: "./dist/view.html",
      onDidOpen(view) {
        views.add(view);
        view.onDidClose(() => views.delete(view));
      },
      tools: {
        snapshot: {
          description: "Read statistics for the session bound to this view",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          run: (_input, { view }) => snapshot(view.sessionId ?? ""),
        },
        refresh: {
          description: "Refresh statistics for this session",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          run: (_input, { view }) => {
            const state = view.sessionId ? sessions.get(view.sessionId) : undefined;
            if (state) refresh(state);
            return snapshot(view.sessionId ?? "");
          },
        },
      },
      resources: {
        [STATE_URI]: { mimeType: "application/json", read: ({ view }) => JSON.stringify(snapshot(view.sessionId ?? "")) },
      },
    }),
    ctx.commands.register("open-statistics", async (call) => {
      if (call.scope.kind !== "session") return;
      const state = sessions.get(call.scope.sessionId);
      if (!state) return;
      if (!state.rowsSnapshotReady) refresh(state);
      await ctx.views.open("statistics", { sessionId: call.scope.sessionId });
    }),
    ctx.commands.register("refresh", (call) => {
      if (call.scope.kind !== "session") return;
      const state = sessions.get(call.scope.sessionId);
      if (state) refresh(state);
    }),
    ctx.workbench.onDidChange(({ sessions: next }) => {
      workbenchEventCount += 1;
      applyWorkbenchReport(next);
    }),
    ctx.context.onDidChange(({ sessionId }) => {
      const state = sessions.get(sessionId);
      if (state) refreshContext(state);
    }),
    ctx.models.onDidGenerate((metrics: GenerationMetrics) => {
      const state = sessions.get(metrics.sessionId);
      if (!state || !isCurrentState(state)) return;
      if (!Number.isFinite(metrics.outputTokensPerSecond) || metrics.outputTokensPerSecond < 0) return;
      state.metricsTurnId = latestTurnHeaders(state.rows.values()).at(-1)?.turnId ?? null;
      if (metrics.phase === "streaming") {
        state.streamingTps = metrics.outputTokensPerSecond;
      } else {
        state.streamingTps = null;
        state.lastAccurateTps = metrics.outputTokensPerSecond;
        state.lastGeneration = metrics;
        refreshTokenUsage(state);
        refreshContext(state);
      }
      publish(state);
    }),
    ctx.env.onDidChange(({ locale: nextLocale }) => {
      locale = nextLocale || "en-US";
      for (const state of sessions.values()) publish(state);
    }),
  );

  void ctx.env
    .get()
    .then(({ locale: currentLocale }) => {
      if (!alive) return;
      locale = currentLocale || "en-US";
      for (const state of sessions.values()) publish(state);
    })
    .catch(() => undefined);

  void ctx.workbench
    .visibleSessions()
    .then((visible) => {
      if (alive && workbenchEventCount === 0) applyWorkbenchReport(visible);
    })
    .catch(() => undefined);

  shutdown = () => {
    if (!alive) return;
    for (const [sessionId, state] of sessions) disposeSession(sessionId, state);
    sessions.clear();
    views.clear();
    stopTimer();
    for (const disposable of disposables) disposable.dispose();
    alive = false;
  };
}

export async function deactivate(): Promise<void> {
  shutdown?.();
  shutdown = null;
}

export const extension: ExtensionModule = { activate, deactivate };
