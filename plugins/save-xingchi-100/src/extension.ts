import type {
  Disposable,
  ExtensionCapabilityInput,
  ExtensionCapabilityOutput,
  ExtensionContext,
  ExtensionModel,
  ViewCall,
  ViewInstance,
  WorkbenchSession,
  WorkspaceRef,
} from "@zcode-dev/plugin-api";

type Policy = NonNullable<ExtensionCapabilityInput<"context.setCompactionPolicy">["policy"]>;
type Status = NonNullable<ExtensionCapabilityOutput<"context.getCompactionStatus">>;
type Values = Record<string, string | number | boolean>;
type Issue = "disabled" | "configuration" | "models" | "permission" | "unavailable" | "syncing";
type DiagnosticKind = "configuration" | "models" | "permission" | "unavailable";
type Diagnostic = { kind: DiagnosticKind; code: string; reason: string };

const STATE_URI = "ui://save-xingchi-100/state";
const DEFAULT_THRESHOLD = 90;
const DEFAULT_LIMIT = 100;
const DEFAULT_VALUES: Values = {
  enabled: false,
  client: "zcode",
  protocol: "responses",
  providerId: "",
  modelId: "",
  compactProviderId: "",
  compactModelId: "",
  threshold: DEFAULT_THRESHOLD,
  limit: DEFAULT_LIMIT,
};

let shutdown: (() => Promise<void>) | undefined;

export async function activate(ctx: ExtensionContext): Promise<void> {
  let alive = true;
  let locale = "en-US";
  let values: Values = { ...DEFAULT_VALUES };
  let sessions: WorkbenchSession[] = [];
  let models: ExtensionModel[] = [];
  let issue: Issue = "disabled";
  let revision = 0;
  let desiredSync = 0;
  let synchronizing: Promise<void> | undefined;
  let configurationVersion = 0;
  let workbenchRevision = 0;
  let workbenchReadRevision = 0;
  let globalPolicyError: Diagnostic | null = null;
  let modelListWarning: Diagnostic | null = null;
  const disposables: Disposable[] = [];
  const views = new Set<ViewInstance>();
  const workspaces = new Map<string, WorkspaceRef>();
  const registered = new Map<string, WorkspaceRef>();
  const statuses = new Map<string, Status>();
  const reads = new Map<string, number>();
  const policyErrors = new Map<string, Diagnostic>();
  const statusFailures = new Map<string, Diagnostic>();
  let workbenchFailure: Diagnostic | null = null;
  const text = (zh: string, en: string) => (locale.startsWith("zh") ? zh : en);
  const workspaceKey = (workspace: WorkspaceRef) =>
    workspace.workspaceIdentity?.trim() || workspace.workspacePath;

  const labels = () => ({
    disabled: text("保护已关闭", "Guard off"),
    configuration: text("待配置", "Configure guard"),
    models: text("模型未配置", "Model unavailable"),
    permission: text("待授权", "Grant access"),
    unavailable: text("宿主未就绪", "Host unavailable"),
    syncing: text("同步中", "Syncing"),
    unmatched: text("未匹配", "No match"),
    ready: text("本地请求", "Local requests"),
    compacting: text("压缩中", "Compacting"),
    blocked: text("保护已阻塞", "Guard blocked"),
  });

  function sanitizedErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== "object" || !("code" in error)) return undefined;
    const code = error.code;
    if (typeof code !== "string") return undefined;
    const trimmed = code.trim();
    return /^[a-zA-Z0-9._:-]{1,80}$/.test(trimmed) ? trimmed : undefined;
  }

  function classify(error: unknown): DiagnosticKind {
    const code = sanitizedErrorCode(error);
    return code === "not-granted" || code === "not-declared" || code === "forbidden"
      ? "permission"
      : "unavailable";
  }

  function diagnostic(
    error: unknown,
    fallbackCode: string,
    reason: string,
    kind?: DiagnosticKind,
  ): Diagnostic {
    return {
      kind: kind ?? classify(error),
      code: sanitizedErrorCode(error) ?? fallbackCode,
      reason,
    };
  }

  function policyErrorFor(workspace?: WorkspaceRef): Diagnostic | null {
    // 配置/模型校验错误影响所有工作区；优先显示它，避免清理失败掩盖真正的阻断原因。
    if (globalPolicyError) return globalPolicyError;
    if (workspace) return policyErrors.get(workspaceKey(workspace)) ?? null;
    for (const current of workspaces.values()) {
      const error = policyErrors.get(workspaceKey(current));
      if (error) return error;
    }
    return null;
  }

  function sessionLabel(session?: WorkbenchSession): string {
    if (values.enabled !== true) return labels().disabled;
    const policyError = policyErrorFor(session?.workspace);
    if (policyError) return labels()[policyError.kind];
    if (workbenchFailure) return labels().unavailable;
    if (!session) return issue === "syncing" ? labels().syncing : labels()[issue];
    const statusError = statusFailures.get(session.sessionId);
    if (statusError) return labels()[statusError.kind];
    const status = statuses.get(session.sessionId);
    if (!status) return issue === "syncing" ? labels().syncing : labels()[issue];
    if (status.phase === "ready")
      return `${labels().ready} ${status.count}/${status.limit ?? values.limit}`;
    switch (status.phase) {
      case "disabled":
        return labels().disabled;
      case "unmatched":
        return labels().unmatched;
      case "compacting":
        return labels().compacting;
      case "blocked":
        return labels().blocked;
      default:
        return labels().unavailable;
    }
  }

  function publish(): void {
    if (!alive) return;
    const baseTooltip = text(
      "本地主链请求计数，含工具续轮；不是服务商剩余额度。点击查看配置与压缩状态。",
      "Local main-chain requests, including tool continuations; not a provider quota. Click for details.",
    );
    const tooltipFor = (session?: WorkbenchSession) => {
      const error =
        policyErrorFor(session?.workspace) ??
        (session ? statusFailures.get(session.sessionId) : undefined);
      return error ? `${baseTooltip} ${error.reason} (${error.code})` : baseTooltip;
    };
    ctx.slots.update("guard-status", { text: sessionLabel(), tooltip: tooltipFor() });
    for (const session of sessions) {
      ctx.slots.update(
        "guard-status",
        { text: sessionLabel(session), tooltip: tooltipFor(session) },
        { sessionId: session.sessionId },
      );
    }
    for (const view of views) view.notify(STATE_URI);
  }

  async function refreshStatus(session: WorkbenchSession): Promise<void> {
    const read = (reads.get(session.sessionId) ?? 0) + 1;
    reads.set(session.sessionId, read);
    const version = configurationVersion;
    try {
      const status = await ctx.context.getCompactionStatus({ sessionId: session.sessionId });
      if (!alive || reads.get(session.sessionId) !== read || version !== configurationVersion)
        return;
      if (status == null) {
        statuses.delete(session.sessionId);
        statusFailures.set(
          session.sessionId,
          diagnostic(
            undefined,
            "status-unavailable",
            text(
              "没有可用的运行中 CLI，或宿主不支持压缩状态。请启动或连接受支持的会话后重试。",
              "No running CLI is available, or the host does not support compaction status. Start or attach a supported session and retry.",
            ),
            "unavailable",
          ),
        );
        ctx.log.info("save-xingchi-100 status", { result: "null" });
      } else {
        statuses.set(session.sessionId, status);
        statusFailures.delete(session.sessionId);
        ctx.log.info("save-xingchi-100 status", { result: status.phase });
      }
      publish();
    } catch (error) {
      if (!alive || reads.get(session.sessionId) !== read || version !== configurationVersion)
        return;
      const failure = diagnostic(
        error,
        "status-failed",
        text(
          "读取压缩状态失败，当前计数可能已过期。请重试同步。",
          "Unable to read compaction status; the current count may be stale. Retry sync.",
        ),
      );
      statusFailures.set(session.sessionId, failure);
      ctx.log.warn("save-xingchi-100 status failed", { code: failure.code });
      publish();
    }
  }

  function configuredPolicy(validateModels: boolean): Policy | null {
    if (values.enabled !== true) {
      issue = "disabled";
      globalPolicyError = null;
      return null;
    }
    const string = (key: string) => (typeof values[key] === "string" ? values[key].trim() : "");
    const providerId = string("providerId");
    const modelId = string("modelId");
    const compactProviderId = string("compactProviderId");
    const compactModelId = string("compactModelId");
    const protocol = values.protocol;
    const threshold = values.threshold;
    const limit = values.limit;
    if (
      values.client !== "zcode" ||
      (protocol !== "responses" && protocol !== "chat-completions") ||
      !providerId ||
      !modelId ||
      !compactProviderId ||
      !compactModelId ||
      typeof threshold !== "number" ||
      typeof limit !== "number" ||
      !Number.isInteger(threshold) ||
      !Number.isInteger(limit) ||
      threshold < 1 ||
      threshold >= limit ||
      limit > DEFAULT_LIMIT
    ) {
      issue = "configuration";
      globalPolicyError = diagnostic(
        undefined,
        "invalid-configuration",
        text(
          "客户端必须为 zcode，协议必须为 responses 或 chat-completions；主模型和摘要模型 ID 必须完整，且满足 1 ≤ 阈值 < 限制 ≤ 100。",
          "Client must be zcode, protocol must be responses or chat-completions, all model IDs must be complete, and 1 ≤ trigger < limit ≤ 100 is required.",
        ),
        "configuration",
      );
      return null;
    }
    if (validateModels) {
      const missing: string[] = [];
      if (!models.some((model) => model.providerId === providerId && model.modelId === modelId))
        missing.push(`${text("主模型", "main")} ${providerId}/${modelId}`);
      if (
        !models.some(
          (model) => model.providerId === compactProviderId && model.modelId === compactModelId,
        )
      )
        missing.push(`${text("摘要模型", "summary")} ${compactProviderId}/${compactModelId}`);
      if (missing.length) {
        issue = "models";
        globalPolicyError = diagnostic(
          undefined,
          "configured-model-missing",
          text(
            `模型列表已读取，但未找到：${missing.join("；")}。请修正配置后重试。`,
            `The model list was read, but these configured IDs were not found: ${missing.join("; ")}. Correct the configuration and retry.`,
          ),
          "models",
        );
        return null;
      }
    }
    issue = "syncing";
    globalPolicyError = null;
    return {
      client: "zcode",
      protocol,
      providerId,
      modelId,
      compactProviderId,
      compactModelId,
      threshold,
      limit,
    };
  }

  async function clearPolicies(): Promise<void> {
    for (const [key, workspace] of registered) {
      try {
        const result = await ctx.context.setCompactionPolicy({
          workspace,
          revision: ++revision,
          policy: null,
        });
        ctx.log.info("save-xingchi-100 policy clear", {
          result: result.applied ? "applied" : "not-applied",
        });
        if (result.applied) {
          registered.delete(key);
          policyErrors.delete(key);
        } else {
          policyErrors.set(
            key,
            diagnostic(
              undefined,
              "clear-not-applied",
              text(
                "宿主没有确认撤销旧策略，请重试同步。",
                "The host did not confirm removal of the old policy. Retry sync.",
              ),
              "unavailable",
            ),
          );
        }
      } catch (error) {
        const failure = diagnostic(
          error,
          "clear-failed",
          text(
            "撤销旧策略失败，请检查授权或宿主状态后重试。",
            "Unable to remove the old policy. Check access or host status and retry.",
          ),
        );
        policyErrors.set(key, failure);
        ctx.log.warn("save-xingchi-100 policy clear failed", { code: failure.code });
      }
    }
  }

  async function reconcile(): Promise<void> {
    const version = configurationVersion;
    policyErrors.clear();
    globalPolicyError = null;
    modelListWarning = null;
    if (values.enabled !== true) {
      models = [];
      issue = "disabled";
      publish();
      await clearPolicies();
      publish();
      return;
    }
    if (workbenchFailure) {
      issue = "unavailable";
      publish();
      return;
    }

    let validateModels = false;
    try {
      models = await ctx.models.list();
      validateModels = true;
      ctx.log.info("save-xingchi-100 models", { count: models.length });
    } catch (error) {
      if (!alive || version !== configurationVersion) return;
      // 列表失败不代表配置 ID 无效；继续注册语法完整的策略，仅暴露可重试的诊断。
      models = [];
      modelListWarning = diagnostic(
        error,
        "models-list-failed",
        text(
          "模型列表暂时不可用，仍按配置中的精确 ID 注册；重试可重新校验模型。",
          "The model list is unavailable; registration continues with the configured exact IDs. Retry to validate them.",
        ),
        "unavailable",
      );
      ctx.log.warn("save-xingchi-100 models failed", { code: modelListWarning.code });
    }
    if (!alive || version !== configurationVersion) return;
    const policy = configuredPolicy(validateModels);
    publish();
    if (!policy) {
      await clearPolicies();
      publish();
      return;
    }
    for (const [key, workspace] of workspaces) {
      if (!alive || version !== configurationVersion) return;
      // 先记入清理集合：RPC 结果丢失不能证明宿主没有接纳策略。
      registered.set(key, workspace);
      try {
        const result = await ctx.context.setCompactionPolicy({
          workspace,
          revision: ++revision,
          policy,
        });
        if (!alive || version !== configurationVersion) return;
        ctx.log.info("save-xingchi-100 policy set", {
          result: result.applied ? "applied" : "not-applied",
        });
        if (!result.applied) {
          policyErrors.set(
            key,
            diagnostic(
              undefined,
              "set-not-applied",
              text(
                "宿主没有确认应用策略，当前计数可能已过期。请重试同步。",
                "The host did not confirm the policy; the current count may be stale. Retry sync.",
              ),
              "unavailable",
            ),
          );
        }
      } catch (error) {
        if (!alive || version !== configurationVersion) return;
        const failure = diagnostic(
          error,
          "set-failed",
          text(
            "写入压缩策略失败，当前计数可能已过期。请检查授权或宿主状态后重试。",
            "Unable to set the compaction policy; the current count may be stale. Check access or host status and retry.",
          ),
        );
        policyErrors.set(key, failure);
        ctx.log.warn("save-xingchi-100 policy set failed", { code: failure.code });
      }
    }
    if (!alive || version !== configurationVersion) return;
    await Promise.all(sessions.map(refreshStatus));
    publish();
  }

  async function sync(): Promise<void> {
    desiredSync++;
    if (synchronizing) return synchronizing;
    synchronizing = (async () => {
      let completed = 0;
      while (alive && completed !== desiredSync) {
        completed = desiredSync;
        await reconcile();
      }
    })().finally(() => {
      synchronizing = undefined;
    });
    return synchronizing;
  }

  function updateSettings(next: Values): void {
    values = { ...DEFAULT_VALUES, ...next };
    configurationVersion++;
    issue = values.enabled === true ? "syncing" : "disabled";
    statuses.clear();
    statusFailures.clear();
    reads.clear();
    policyErrors.clear();
    globalPolicyError = null;
    modelListWarning = null;
    models = [];
    publish();
    void sync().catch(() => {
      if (!alive) return;
      issue = "unavailable";
      publish();
    });
  }

  function effectiveProtocol(status?: Status | null): Policy["protocol"] | null {
    switch (status?.protocol) {
      case "openai-responses":
        return "responses";
      case "openai-chat-completions":
        return "chat-completions";
      default:
        return null;
    }
  }

  function snapshot(call: ViewCall) {
    const scope = call.view.scope;
    const sessionId = scope.kind === "session" ? scope.sessionId : undefined;
    const session = sessions.find((candidate) => candidate.sessionId === sessionId);
    const workspace =
      session?.workspace ?? (scope.kind === "workspace" ? scope.workspace : undefined);
    const status = sessionId ? (statuses.get(sessionId) ?? null) : null;
    const policyError = policyErrorFor(workspace);
    const statusError = sessionId ? (statusFailures.get(sessionId) ?? null) : null;
    return {
      locale,
      title: "Save Xingchi 100",
      version: ctx.extension.version,
      label: sessionLabel(session),
      enabled: values.enabled === true,
      settings: values,
      configuredProtocol: values.protocol,
      effectiveProtocol: effectiveProtocol(status),
      effectiveProtocolId: status?.protocol ?? null,
      status,
      statusStale: Boolean(policyError || statusError || workbenchFailure),
      policyError,
      statusError,
      workbenchError: workbenchFailure,
      modelListWarning,
      models: models.map(({ providerId, modelId, providerName }) => ({
        providerId,
        modelId,
        providerName,
      })),
      sessionId: sessionId ?? null,
      stateUri: STATE_URI,
    };
  }

  function applyWorkbenchReport(next: WorkbenchSession[], reloadSettings = true): void {
    if (!alive) return;
    workbenchRevision++;
    // 立即使旧报告期间的策略/状态写入失效，再异步重读设置并同步最新工作区。
    configurationVersion++;
    sessions = [...next];
    workbenchFailure = null;
    // onDidChange/visibleSessions 都是 Renderer 的完整报告；当前集合必须替换，不能累积历史工作区。
    workspaces.clear();
    for (const session of sessions)
      workspaces.set(workspaceKey(session.workspace), session.workspace);
    const visible = new Set(sessions.map((session) => session.sessionId));
    for (const id of statuses.keys()) if (!visible.has(id)) statuses.delete(id);
    for (const id of statusFailures.keys()) if (!visible.has(id)) statusFailures.delete(id);
    for (const id of reads.keys()) if (!visible.has(id)) reads.delete(id);
    policyErrors.clear();
    publish();
    if (!reloadSettings) return;
    const version = configurationVersion;
    // 重连后的首份 workbench 快照也是重新读取设置的边界，不能重放断线前的旧开关。
    void ctx.settings
      .get()
      .then((settings) => {
        if (alive && version === configurationVersion) updateSettings(settings.values);
      })
      .catch((error) => {
        if (!alive || version !== configurationVersion) return;
        const failure = diagnostic(
          error,
          "settings-read-failed",
          text(
            "重新读取插件设置失败，当前计数可能已过期。请重试同步。",
            "Unable to reload plugin settings; the current count may be stale. Retry sync.",
          ),
        );
        globalPolicyError = failure;
        issue = failure.kind === "permission" ? "permission" : "unavailable";
        ctx.log.warn("save-xingchi-100 settings failed", { code: failure.code });
        publish();
      });
  }

  async function refreshVisibleSessions(): Promise<void> {
    const read = ++workbenchReadRevision;
    const visibleRevision = workbenchRevision;
    try {
      const next = await ctx.workbench.visibleSessions();
      if (!alive || read !== workbenchReadRevision || workbenchRevision !== visibleRevision) return;
      applyWorkbenchReport(next, false);
    } catch (error) {
      if (!alive || read !== workbenchReadRevision || workbenchRevision !== visibleRevision) return;
      configurationVersion++;
      workbenchFailure = diagnostic(
        error,
        "workbench-read-failed",
        text("读取可见会话失败，请重试同步。", "Unable to read visible sessions. Retry sync."),
        "unavailable",
      );
      issue = values.enabled === true ? "unavailable" : "disabled";
      ctx.log.warn("save-xingchi-100 workbench failed", { code: workbenchFailure.code });
      publish();
    }
  }

  disposables.push(
    ctx.commands.register("open-status", (call) =>
      ctx.views.open(
        "status",
        call.scope.kind === "session"
          ? { sessionId: call.scope.sessionId }
          : call.scope.kind === "workspace"
            ? { workspace: call.scope.workspace }
            : "app",
      ),
    ),
  );
  disposables.push(
    ctx.views.register("status", {
      entry: "./dist/view.html",
      onDidOpen(view) {
        views.add(view);
        view.onDidClose(() => views.delete(view));
      },
      tools: {
        state: {
          description: "Read this plugin's settings and the runtime-owned request guard status",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          run: (_input, call) => snapshot(call),
        },
        authorize: {
          description: "Ask the user to grant the session access declared by this plugin",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          run: async (_input, call) => {
            await ctx.grants.request();
            await sync();
            return snapshot(call);
          },
        },
        refresh: {
          description:
            "Reload saved settings, validate models and synchronize this plugin's policy",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          run: async (_input, call) => {
            const settings = await ctx.settings.get();
            updateSettings(settings.values);
            await refreshVisibleSessions();
            await sync();
            return snapshot(call);
          },
        },
      },
      resources: {
        [STATE_URI]: {
          mimeType: "application/json",
          read: (call) => JSON.stringify(snapshot(call)),
        },
      },
    }),
  );

  disposables.push(ctx.settings.onDidChange(({ values: next }) => updateSettings(next)));
  disposables.push(
    ctx.env.onDidChange((env) => {
      locale = env.locale;
      publish();
    }),
  );
  disposables.push(ctx.workbench.onDidChange(({ sessions: next }) => applyWorkbenchReport(next)));
  disposables.push(
    ctx.context.onDidChange(({ sessionId }) => {
      const session = sessions.find((candidate) => candidate.sessionId === sessionId);
      if (session && values.enabled === true) void refreshStatus(session);
    }),
  );
  disposables.push(
    ctx.models.onDidGenerate((event) => {
      if (event.phase !== "final" || values.enabled !== true) return;
      const session = sessions.find((candidate) => candidate.sessionId === event.sessionId);
      if (session) void refreshStatus(session);
    }),
  );
  shutdown = async () => {
    alive = false;
    configurationVersion++;
    for (const disposable of disposables) disposable.dispose();
    await synchronizing?.catch(() => undefined);
    await clearPolicies();
    views.clear();
    statuses.clear();
    statusFailures.clear();
    registered.clear();
    workspaces.clear();
  };
  try {
    try {
      locale = (await ctx.env.get()).locale;
    } catch {
      // env.onDidChange supplies the locale once the renderer is available.
    }
    publish();
    const version = configurationVersion;
    const settings = await ctx.settings.get();
    if (alive && version === configurationVersion) updateSettings(settings.values);
    await refreshVisibleSessions();
    await sync();
  } catch (error) {
    if (alive) {
      const failure = diagnostic(
        error,
        "activation-failed",
        text("插件激活失败，请重试同步。", "Plugin activation failed. Retry sync."),
      );
      globalPolicyError = failure;
      issue = failure.kind === "permission" ? "permission" : "unavailable";
      ctx.log.warn("save-xingchi-100 activation failed", { code: failure.code });
      publish();
    }
  }
}

export async function deactivate(): Promise<void> {
  const dispose = shutdown;
  shutdown = undefined;
  await dispose?.();
}
