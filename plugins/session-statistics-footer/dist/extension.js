             
             
                            
                   
                  
                    
                   
                               
             
                        
             
                   
                                        
                                                                       

                                                                             
                                                                                 

const FOOTER_ITEM_ID = "session-statistics";
const ROW_PAGE_LIMIT = 200;
const READ_ROWS_MAX_PAGES = 100_000;
const SLOT_TEXT_LIMIT = 160;
const SLOT_TOOLTIP_LIMIT = 200;

                     
                              
                                
                                                 
                          
                   
                    
                         
                           
                         
                             
                             
                            
                                 
                              
                                      
  

let shutdown                      = null;

function isCurrent(
  alive         ,
  state              ,
  sessions                           ,
)          {
  return alive && sessions.get(state.workbench.sessionId) === state;
}

function sanitizeErrorCode(error         )                     {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" && /^[a-zA-Z0-9._:-]{1,80}$/.test(code) ? code : undefined;
}

function toTimestamp(value                    )                {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function latestTurnHeaders(rows                      )                  {
  const headers = new Map                       ();
  for (const row of rows) {
    if (row.kind === "turnHeader") headers.set(row.turnId, row);
  }
  return [...headers.values()];
}

function hasRunningTurn(state              )          {
  return latestTurnHeaders(state.rows.values()).some((row) => row.state === "running");
}

function summarizeRows(state              , now        ) {
  const headers = latestTurnHeaders(state.rows.values());
  const turnIds = new Set(headers.map((row) => row.turnId));
  const toolCallIds = new Set        ();
  for (const row of state.rows.values()) {
    if (row.kind === "toolCall" && row.toolCallId) toolCallIds.add(row.toolCallId);
  }

  const totalMs = headers.reduce((total, row) => {
    if (row.state === "running") {
      const startedAt = toTimestamp(row.startedAt) ?? now;
      const liveElapsed = Math.max(0, now - startedAt);
      const sinceLastRow = Math.max(0, now - state.lastRowsChangedAt);
      return total + Math.max(row.activeMs ?? 0, liveElapsed, (row.activeMs ?? 0) + sinceLastRow);
    }
    if (row.activeMs !== undefined) return total + Math.max(0, row.activeMs);
    const startedAt = toTimestamp(row.startedAt);
    const endedAt = toTimestamp(row.endedAt);
    return total + (startedAt !== null && endedAt !== null ? Math.max(0, endedAt - startedAt) : 0);
  }, 0);

  return {
    turns: turnIds.size,
    tools: toolCallIds.size,
    steps: turnIds.size + toolCallIds.size,
    totalMs,
    running: headers.some((row) => row.state === "running"),
  };
}

function compactNumber(value        , locale        )         {
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function numberText(value        , locale        , maximumFractionDigits = 0)         {
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
}

function durationText(milliseconds        , locale        )         {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainder = String(seconds % 60).padStart(2, "0");
  if (locale.startsWith("zh")) return minutes > 0 ? `${minutes}分${remainder}秒` : `${seconds}秒`;
  return minutes > 0 ? `${minutes}m ${remainder}s` : `${seconds}s`;
}

function limited(value        , maximum        )         {
  return value.length > maximum ? value.slice(0, maximum) : value;
}

function clearFooter(ctx                  , sessionId        )       {
  ctx.slots.update(FOOTER_ITEM_ID, { text: null, tooltip: null, visible: null }, { sessionId });
}

function footerValue(
  state              ,
  now        ,
  locale        ,
)                                    {
  const rows = summarizeRows(state, now);
  const usage = state.tokenUsage;
  const composition = state.contextUsage;
  const usedContextTokens = composition
    ? (composition.providerContextTokens ?? composition.estimatedTokens)
    : null;
  const contextWindow = composition?.model.contextWindow ?? null;
  const contextPercent =
    usedContextTokens !== null && contextWindow !== null && contextWindow > 0
      ? Math.round((usedContextTokens / contextWindow) * 100)
      : null;
  const cacheBasis = usage ? usage.inputTokens + usage.cacheReadTokens : 0;
  const cachePercent =
    usage && cacheBasis > 0 ? Math.round((usage.cacheReadTokens / cacheBasis) * 100) : null;
  const tps = rows.running ? (state.streamingTps ?? state.lastAccurateTps) : state.lastAccurateTps;
  const text = [
    `↻ ${numberText(rows.turns, locale)}`,
    `≡ ${numberText(rows.steps, locale)}`,
    `${usage ? compactNumber(usage.totalTokens, locale) : "—"} tok`,
    `${tps === null ? "—" : numberText(tps, locale, 1)} tok/s`,
    `${numberText(rows.tools, locale)} ${locale.startsWith("zh") ? "工具" : "tools"}`,
    durationText(rows.totalMs, locale),
    `${contextPercent === null ? "—" : `${contextPercent}%`} ctx`,
  ].join(" · ");

  const tokenDetail = usage
    ? `in ${compactNumber(usage.inputTokens, locale)} / out ${compactNumber(usage.outputTokens, locale)} / reason ${compactNumber(usage.reasoningTokens, locale)} / cache R${compactNumber(usage.cacheReadTokens, locale)} W${compactNumber(usage.cacheCreationTokens, locale)}${cachePercent === null ? "" : ` (${cachePercent}%)`}`
    : locale.startsWith("zh")
      ? "Token：当前版本或来源不提供"
      : "Token usage unavailable for this version or source";
  const contextDetail = composition
    ? `ctx ${usedContextTokens === null ? "—" : compactNumber(usedContextTokens, locale)}/${contextWindow === null ? "—" : compactNumber(contextWindow, locale)} (${contextPercent === null ? "—" : `${contextPercent}%`}; ${composition.providerContextTokens === undefined ? "estimate" : "provider"})`
    : locale.startsWith("zh")
      ? "上下文：当前版本或来源不提供"
      : "Context unavailable for this version or source";
  const timingDetail = locale.startsWith("zh")
    ? "总耗时优先使用 turnHeader.activeMs；运行中当前轮次用本地时钟补齐"
    : "Duration prefers turnHeader.activeMs; the live turn is supplemented by the local clock";
  const tooltip = [tokenDetail, contextDetail, timingDetail].join(" · ");
  return { text: limited(text, SLOT_TEXT_LIMIT), tooltip: limited(tooltip, SLOT_TOOLTIP_LIMIT) };
}

async function readAllRows(
  ctx                  ,
  sessionId        ,
  expectedLogEpoch        ,
  isValid               ,
)                                          {
  const rows = new Map                    ();
  let beforeRowId                    ;
  for (let pageIndex = 0; pageIndex < READ_ROWS_MAX_PAGES; pageIndex += 1) {
    if (!isValid()) return null;
    const input = {
      sessionId,
      limit: ROW_PAGE_LIMIT,
      ...(beforeRowId === undefined ? {} : { beforeRowId }),
    };
    const page                        = await ctx.sessions.readRows(input);
    if (!isValid() || page.logEpoch !== expectedLogEpoch) return null;
    for (const row of page.rows) rows.set(row.rowId, row);
    if (!page.hasMore || page.rows.length === 0) return rows;

    const nextBeforeRowId = page.rows[0]?.rowId;
    if (
      nextBeforeRowId === undefined ||
      (beforeRowId !== undefined && nextBeforeRowId >= beforeRowId)
    ) {
      return rows;
    }
    beforeRowId = nextBeforeRowId;
  }
  return rows;
}

export async function activate(ctx                  )                {
  let alive = true;
  let locale = "en-US";
  let workbenchEventCount = 0;
  let timer                = null;
  let timerSessionId                = null;
  const sessions = new Map                      ();
  const disposables               = [];

  const isCurrentState = (state              ) => isCurrent(alive, state, sessions);

  function publish(state              , now = Date.now())       {
    if (!isCurrentState(state) || !state.rowsSnapshotReady) return;
    const value = footerValue(state, now, locale);
    ctx.slots.update(
      FOOTER_ITEM_ID,
      { text: value.text, tooltip: value.tooltip, visible: true },
      { sessionId: state.workbench.sessionId },
    );
  }

  function stopTimer()       {
    if (timer !== null) clearInterval(timer);
    timer = null;
    timerSessionId = null;
  }

  function syncTimer()       {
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

  function refreshTokenUsage(state              )       {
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
      });
  }

  function refreshContext(state              )       {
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

  function rebuildHistory(state              )       {
    const rebuildId = ++state.rebuildId;
    const pending = new Map                    ();
    state.pendingUpserts = pending;
    const logEpoch = state.logEpoch;
    if (!logEpoch) return;
    const isValid = () =>
      isCurrentState(state) && state.rebuildId === rebuildId && state.logEpoch === logEpoch;

    void readAllRows(ctx, state.workbench.sessionId, logEpoch, isValid)
      .then((rows) => {
        if (!rows || !isValid() || state.pendingUpserts !== pending) return;
        for (const [rowId, row] of pending) rows.set(rowId, row);
        state.rows = rows;
        state.pendingUpserts = null;
        state.rowsSnapshotReady = true;
        state.lastRowsChangedAt = Date.now();
        publish(state);
        syncTimer();
      })
      .catch((error         ) => {
        if (!isValid() || state.pendingUpserts !== pending) return;
        state.pendingUpserts = null;
        state.rowsSnapshotReady = false;
        clearFooter(ctx, state.workbench.sessionId);
        ctx.log.warn("session statistics rows refresh failed", {
          code: sanitizeErrorCode(error) ?? "unavailable",
        });
        syncTimer();
      });
  }

  function applyRowsEvent(state              , event                  )       {
    if (!isCurrentState(state)) return;
    state.lastRowsChangedAt = Date.now();
    if (event.kind === "reset") {
      state.logEpoch = event.logEpoch;
      state.revision = event.revision;
      state.rows = new Map(event.rows.map((row) => [row.rowId, row]));
      state.rowsSnapshotReady = true;
      publish(state);
      rebuildHistory(state);
      refreshTokenUsage(state);
      refreshContext(state);
      syncTimer();
      return;
    }

    if (event.revision < state.revision) return;
    if (state.logEpoch !== event.logEpoch) {
      state.logEpoch = event.logEpoch;
      state.revision = event.revision;
      state.rowsSnapshotReady = false;
      clearFooter(ctx, state.workbench.sessionId);
      rebuildHistory(state);
      refreshTokenUsage(state);
      refreshContext(state);
      return;
    }
    state.revision = event.revision;
    if (event.kind === "stale") {
      state.rowsSnapshotReady = false;
      clearFooter(ctx, state.workbench.sessionId);
      rebuildHistory(state);
      refreshTokenUsage(state);
      refreshContext(state);
      syncTimer();
      return;
    }

    for (const row of event.upserted) {
      state.rows.set(row.rowId, row);
      state.pendingUpserts?.set(row.rowId, row);
    }
    publish(state);
    syncTimer();
  }

  function disposeSession(sessionId        , state              )       {
    state.rebuildId += 1;
    state.tokenRequestId += 1;
    state.contextRequestId += 1;
    state.rowsSubscription?.dispose();
    clearFooter(ctx, sessionId);
  }

  function applyWorkbenchReport(workbenchSessions                             )       {
    const unique = new Map                          ();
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
      const state               = {
        workbench: session,
        rows: new Map(),
        pendingUpserts: null,
        logEpoch: null,
        revision: -1,
        rebuildId: 0,
        tokenRequestId: 0,
        contextRequestId: 0,
        tokenUsage: null,
        contextUsage: null,
        rowsSnapshotReady: false,
        lastRowsChangedAt: Date.now(),
        lastAccurateTps: null,
        streamingTps: null,
        rowsSubscription: null,
      };
      sessions.set(session.sessionId, state);
      state.rowsSubscription = ctx.sessions.onDidChangeRows(
        { sessionId: session.sessionId },
        (event) => applyRowsEvent(state, event),
        (error) => {
          if (!isCurrentState(state)) return;
          state.rowsSnapshotReady = false;
          clearFooter(ctx, session.sessionId);
          ctx.log.warn("session statistics rows subscription ended", {
            code: sanitizeErrorCode(error) ?? "unavailable",
          });
          syncTimer();
        },
      );
    }
    syncTimer();
  }

  disposables.push(
    ctx.commands.register("refresh", (call) => {
      if (call.scope.kind !== "session") return;
      const state = sessions.get(call.scope.sessionId);
      if (!state) return;
      refreshTokenUsage(state);
      refreshContext(state);
    }),
    ctx.workbench.onDidChange(({ sessions: next }) => {
      workbenchEventCount += 1;
      applyWorkbenchReport(next);
    }),
    ctx.context.onDidChange(({ sessionId }) => {
      const state = sessions.get(sessionId);
      if (state) refreshContext(state);
    }),
    ctx.models.onDidGenerate((metrics                   ) => {
      const state = sessions.get(metrics.sessionId);
      if (!state) return;
      if (metrics.phase === "streaming") {
        state.streamingTps = metrics.outputTokensPerSecond;
      } else {
        state.streamingTps = null;
        state.lastAccurateTps = metrics.outputTokensPerSecond;
        refreshTokenUsage(state);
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
    stopTimer();
    for (const disposable of disposables) disposable.dispose();
    alive = false;
  };
}

export async function deactivate()                {
  shutdown?.();
  shutdown = null;
}

export const extension                  = { activate, deactivate };
