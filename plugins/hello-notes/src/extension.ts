// hello-notes 扩展：在扩展进程里常驻，向四个插槽提供数据，并提供一个不依赖会话的「笔记」视图。
// 类型只用 import type 从 @zcode-dev/plugin-api 导入；构建时剥掉类型，产物没有运行时依赖。
import type {
  CommandCall,
  Disposable,
  ExtensionContext,
  ResolvedScope,
  ScopeInput,
  ViewInstance,
} from "@zcode-dev/plugin-api";
import type { Note } from "../lib/notes-store.mjs";
import { addNote, deleteNote, readNotes, searchNotes, watchNotes } from "../lib/notes-store.mjs";

type Values = Record<string, string | number | boolean>;

// 扩展视图自己的资源只作「有变化」的信号：页面订阅它，收到 resources/updated 后重新调 snapshot。
const STATE_URI = "ui://hello-notes/state";
const MENTION_LIMIT = 20;
const DEFAULT_VALUES: Values = { maxNotes: 200, showStatus: true };

let shutdown: (() => void) | undefined;

export async function activate(ctx: ExtensionContext): Promise<void> {
  const dataDir = ctx.extension.dataPath;
  const disposables: Disposable[] = [];
  const views = new Set<ViewInstance>();
  let notes: Note[] = [];
  let values: Values = { ...DEFAULT_VALUES };
  let locale = "en-US";
  let unseen = false;
  let alive = true;
  const text = (zh: string, en: string) => (locale.startsWith("zh") ? zh : en);

  function publish(): void {
    if (!alive) return;
    const count = notes.length;
    // composer.status 只在设置了 text 时显示；补丁里字段为 null 表示清除。
    ctx.slots.update("notes-count", {
      text: values.showStatus === false ? null : text(`笔记 ${count}`, `${count} notes`),
      tooltip: text("点击打开笔记", "Open notes"),
    });
    ctx.slots.update("nav-notes", {
      tooltip: text(`${count} 条笔记`, `${count} notes`),
      badge: unseen && views.size === 0 ? "dot" : null,
    });
    for (const view of views) view.notify(STATE_URI);
  }

  async function reload(): Promise<void> {
    try {
      const next = await readNotes(dataDir);
      if (!alive) return;
      if (next.length > notes.length) unseen = true;
      notes = next;
    } catch (error) {
      ctx.log.warn("read notes failed", (error as Error).message);
    }
    publish();
  }

  function snapshot() {
    return {
      locale,
      version: ctx.extension.version,
      limit: Number(values.maxNotes) || 200,
      notes: searchNotes(notes, "", notes.length),
      stateUri: STATE_URI,
    };
  }

  // 宿主传进来的作用域是补全后的 ResolvedScope；调用能力时传 ScopeInput。
  function toScopeInput(scope: ResolvedScope): ScopeInput {
    if (scope.kind === "session") return { sessionId: scope.sessionId };
    if (scope.kind === "workspace") return { workspace: scope.workspace };
    return "app";
  }

  disposables.push(
    ctx.commands.register("open-notes", (call: CommandCall) =>
      ctx.views.open("notes", toScopeInput(call.scope)),
    ),
    // composer.mention：参数 { query }，返回候选项数组；选中后 insertText 原文进入输入框。
    ctx.commands.register("search-notes", (call: CommandCall) => {
      const query = typeof call.args?.query === "string" ? call.args.query : "";
      return searchNotes(notes, query, MENTION_LIMIT).map((note) => ({
        id: note.id,
        label: note.text.length > 60 ? `${note.text.slice(0, 59)}…` : note.text,
        description: note.tags.length ? `#${note.tags.join(" #")}` : note.createdAt.slice(0, 10),
        insertText: `[note ${note.id}] ${note.text}`.slice(0, 4000),
      }));
    }),
    ctx.views.register("notes", {
      entry: "./dist/view.html",
      onDidOpen(view) {
        views.add(view);
        unseen = false;
        view.onDidClose(() => views.delete(view));
        publish();
      },
      tools: {
        snapshot: {
          description: "Read all notes for the view",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          run: () => snapshot(),
        },
        add: {
          description: "Add a note from the view",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
            additionalProperties: false,
          },
          run: async (input) => {
            const { text: body } = input as { text: string };
            await addNote(dataDir, { text: body }, { maxNotes: Number(values.maxNotes) });
            await reload();
            unseen = false;
            return snapshot();
          },
        },
        remove: {
          description: "Delete a note from the view",
          inputSchema: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
            additionalProperties: false,
          },
          run: async (input) => {
            await deleteNote(dataDir, (input as { id: string }).id);
            await reload();
            return snapshot();
          },
        },
      },
      resources: {
        [STATE_URI]: { mimeType: "application/json", read: () => JSON.stringify(snapshot()) },
      },
    }),
    // MCP 服务（由 CLI 按会话启动）写入同一个数据目录；用文件系统事件感知，不轮询。
    watchNotes(dataDir, () => void reload()),
    ctx.settings.onDidChange(({ values: next }) => {
      values = { ...DEFAULT_VALUES, ...next };
      publish();
    }),
    ctx.env.onDidChange((env) => {
      locale = env.locale;
      publish();
    }),
  );

  shutdown = () => {
    alive = false;
    for (const disposable of disposables) disposable.dispose();
    views.clear();
  };

  // 激活期间的注册是事务：activate 超过 10 秒或抛错会全部丢弃，所以初始读取失败只记日志。
  try {
    values = { ...DEFAULT_VALUES, ...(await ctx.settings.get()).values };
  } catch (error) {
    ctx.log.warn("settings unavailable", (error as Error).message);
  }
  try {
    locale = (await ctx.env.get()).locale;
  } catch {
    // Renderer 还没报告语言时 env.get 抛 host-unavailable；env.onDidChange 之后会补上。
  }
  await reload();
  unseen = false;
  publish();
  ctx.log.info(`activated with ${notes.length} notes`);
}

export function deactivate(): void {
  shutdown?.();
  shutdown = undefined;
}
