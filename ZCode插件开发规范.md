# ZCode 插件开发规范与准则

> 依据：`D:\code\ai\ZCode` 工作区（2026-11-28，`master`，HEAD `9b1d5651`）的源码与设计文档。插件 API 版本：已提交 `1.4.0`，工作区未提交改动为 `1.5.0`。
> 示例：[plugins/hello-notes](plugins/hello-notes/README.md)，覆盖技能、命令、MCP、Hook、扩展五种组件。
> 规范中「必须」是宿主会拒绝或出错的硬约束，「应当」是工程准则。每条规则后的括号给出来源，路径相对 ZCode 仓库根。

## 目录

1. [插件模型](#1-插件模型)
2. [目录与清单](#2-目录与清单)
3. [组件规范](#3-组件规范)：技能、命令、子代理、MCP、Hook、UI Plugin、扩展
4. [扩展（Extension）详解](#4-扩展extension详解)
5. [安全与信任](#5-安全与信任)
6. [版本与兼容](#6-版本与兼容)
7. [市场、安装与分发](#7-市场安装与分发)
8. [测试与验证](#8-测试与验证)
9. [常见问题](#9-常见问题)
10. [提交前检查清单](#10-提交前检查清单)
11. [示例 hello-notes 说明](#11-示例-hello-notes-说明)
12. [调研中发现的问题](#12-调研中发现的问题)

---

## 1. 插件模型

插件是一个安装单元：一个目录，一份 `plugin.json`，里面声明若干组件。插件 id 是 `<name>@<市场 id>`，例如 `hello-notes@dev-test5-plugin-demo`（`apps/zcode-cli/docs/design/v2/plugin-compat.md`「Plugin Identity」）。

| 组件 | 运行在哪里 | 生命周期 | 适合做什么 | 清单入口 |
| --- | --- | --- | --- | --- |
| 技能 Skill | 模型上下文，按需加载 `SKILL.md` | 会话 | 给模型的流程与知识 | `skills` 或默认 `skills/` |
| 斜杠命令 Command | 模型上下文，展开成提示词 | 会话 | 用户主动触发的固定任务 | `commands` |
| 子代理 Agent | CLI 子代理运行时 | 会话 | 专门角色的子任务 | `agents` 或默认 `agents/` |
| MCP 服务 | CLI 启动的子进程（stdio/HTTP） | 每个会话一个进程 | 给模型的工具、资源 | `mcpServers` 或 `.mcp.json` |
| Hook | CLI 执行的命令 | 事件触发 | 会话开始注入上下文、工具前后拦截 | `hooks/hooks.json` |
| UI Plugin（MCP Apps） | 桌面沙箱页面 + 插件 MCP 服务 | 挂在会话上 | 工具结果里的交互页面、会话侧栏编辑器 | `ui.surfaces` + 工具 `_meta.ui` |
| 扩展 Extension | 全 App 唯一的扩展进程（Node） | 常驻，不依赖会话 | 输入框状态位、导航入口、`@` 候选、独立视图、读写会话 | `extension` + 顶层 `slots` |

选型准则：

- 只是让模型「会做某件事」，用技能；用户要一键触发，加命令。
- 模型需要调用外部系统或本地能力，用 MCP 服务。
- 要在会话事件上自动执行，用 Hook。
- 要在对话里给用户一个可交互页面，并且页面属于某个会话，用 UI Plugin。
- 要在没有会话时显示数据、常驻运行代码、占用壳层插槽或操作会话，用扩展。
- 只为当前问题临时生成一个页面，用 Gen UI，不必开发插件（`UI_PLUGIN.md`「Gen UI 与 UI Plugin 怎么选」）。

组件按需组合，只声明真正存在的组件（`apps/zcode-cli/packages/plugin-creator-plugin/skills/plugin-creator/references/plugin-json-spec.md`）。

---

## 2. 目录与清单

### 2.1 推荐目录结构

```text
<market-root>/
  marketplace.json                 市场目录（本地开发市场）
  <plugin-name>/                   目录名必须等于清单 name
    .zcode-plugin/plugin.json      ZCode 清单（首选）
    package.json                   有扩展时必须 "type": "module"
    skills/<skill>/SKILL.md
    commands/<command>.md
    agents/<agent>.md
    hooks/hooks.json               自动加载，不要在清单里重复指向
    mcp/server.mjs | dist/server.mjs
    src/                           扩展、页面源码
    dist/                          构建产物（安装副本需要它）
    README.md
```

安装时宿主把整个插件目录复制进安装缓存 `~/.zcode/cli/plugins/cache/<市场>/<插件>/<版本>/`（本次在 CLI 上实测）。插件目录里不要放 `node_modules`、测试数据或大文件；需要依赖时打包进 `dist/`。

### 2.2 清单发现顺序

插件根目录按顺序取第一个存在的清单（`docs/plugin-hooks-compat.md`「Manifest 发现顺序」）：

1. `.zcode-plugin/plugin.json`
2. `.claude-plugin/plugin.json`
3. `.codex-plugin/plugin.json`

`.zcode-plugin` 与 Claude Code 使用相同字段名。同时兼容 Claude Code 时，可以保留 `.claude-plugin/plugin.json` 与 `.mcp.json`，把 ZCode 专用的 MCP 配置写在 `.zcode-plugin/plugin.json` 的 `mcpServers` 里，同名服务以清单为准。

### 2.3 顶层字段

| 字段 | 必须 | 规则 |
| --- | --- | --- |
| `name` | 是 | 稳定标识，是插件 id 的前半段。小写字母、数字、`-`，不超过 64 字符；与目录名一致。改名等于新插件，旧数据与授权不迁移 |
| `version` | 是 | 语义版本 `x.y.z`。每次分发内容变化都要递增，并同步到市场条目 |
| `description` | 应当 | 真实描述插件做什么，不要留脚手架文案 |
| `author`、`license`、`homepage`、`repository` | 否 | 元数据 |
| `skills`、`commands`、`agents` | 否 | 相对路径或路径数组，必须在插件根目录内 |
| `mcpServers` | 否 | 内联对象，或指向 MCP 配置文件的相对路径 |
| `hooks` | 否 | 补充 hook 文件或内联对象；标准位置 `hooks/hooks.json` 自动加载 |
| `userConfig` | 否 | 用户设置项，见 2.5 |
| `ui` | 否 | `ui.surfaces`，UI Plugin 的侧栏面板，见 3.6 |
| `extension` | 否 | 扩展声明，见第 4 章 |
| `slots` | 否 | 壳层插槽入口，见 4.4。在顶层，不在 `extension` 里 |

CLI 只校验它认识的字段，未知顶层键原样保留（`extension-host.md` §5「事实」）。`outputStyles`、`lspServers`、`channels`、`settings` 会被忽略并给出诊断（`plugin-compat.md`「Manifest Discovery」）。

### 2.4 变量

组件配置可以引用下列变量，Claude 与 ZCode 同名变量等价（`plugin-compat.md`「Variable Expansion」）：

| 变量 | 含义 |
| --- | --- |
| `${ZCODE_PLUGIN_ROOT}` / `${CLAUDE_PLUGIN_ROOT}` | 插件安装目录（安装缓存里的副本，不是源码目录） |
| `${ZCODE_PLUGIN_DATA}` / `${CLAUDE_PLUGIN_DATA}` | 插件持久数据目录 `~/.zcode/cli/plugins/data/<插件 id>/`，升级后保留，卸载时删除 |
| `${ZCODE_PROJECT_DIR}` / `${CLAUDE_PROJECT_DIR}` | 当前工作区目录 |
| `${user_config.<key>}` | 用户设置值 |
| `${GITHUB_TOKEN}` 等进程环境变量 | 只在密钥位置展开：`stdio.env`、HTTP/SSE `headers`、OAuth `clientSecret` |

规则：

- 必须用变量定位插件文件，不要猜安装缓存路径。
- 任意进程环境变量不会在 `command`、`args`、`cwd`、`url` 等字段展开；这些字段会出现在模型可见信息或进程列表里。
- 标记 `sensitive` 的设置只能用在密钥位置。
- 引用的值缺失时，只停用受影响的那个 MCP 服务，并给出 `plugin_variable_missing` 诊断。

### 2.5 用户设置 `userConfig`

```json
"userConfig": {
  "maxNotes": { "type": "number", "default": 200, "title": "笔记上限 / Note limit", "description": "..." },
  "apiToken": { "type": "string", "sensitive": true, "required": true, "title": "API Token" }
}
```

- 每项只允许 `type`（`string`、`number`、`boolean`、`directory`、`file`）、`default`、`title`、`description`、`required`、`sensitive`（`packages/shared/src/zcode-protocol/index.ts` 的 `zcodePluginUserConfigOptionSchema`，strict）。
- 设置界面在 **设置 → 插件 → <插件> → 选项**，不需要会话。
- 敏感值存在 CLI 私有文件（0600），不进 `config.json`（`plugin-compat.md`「Sensitive Option Storage」）。
- MCP 用 `${user_config.<key>}` 读，扩展用 `ctx.settings.get()` 读。
- 仓库里的 `plugins.options` 不生效：克隆的项目不能替用户改插件设置。
- 带默认行为风险的开关应当默认关闭（参考仓库里 `plugins/save-xingchi-100` 的 `enabled: false`）。

---

## 3. 组件规范

### 3.1 技能 Skill

- 结构：`skills/<skill-name>/SKILL.md`，YAML frontmatter 必须有 `name` 与 `description`。
- `description` 决定模型何时加载它：写清「做什么」和「什么时候用」。
- 清单写了 `skills` 时只用声明路径，不再补默认 `skills/`；空数组表示不加载技能。没写时用默认 `skills/`。
- 一个入口目录自身有 `SKILL.md` 时只加载它自己，否则扫描一层子目录（`plugin-compat.md`「Skills」）。
- 插件技能同时有全名 `<插件名>:<技能名>` 与裸名，模型上下文优先展示全名（`docs/plugin-hooks-compat.md`「内置 Superpowers」）。
- 正文应当给出具体工具名与规则。插件 MCP 工具在模型侧的名字是 `mcp__<服务名>__<工具名>`，服务名里的非标识符字符换成 `_`。

### 3.2 斜杠命令 Command

- Markdown 文件，文件名即命令名：`commands/note-summary.md` → `/note-summary`。文件名可以含 `_`、`-`、`:` 与子目录。
- frontmatter：`description`、`argument-hint`，以及 ZCode 扩展字段 `skills`（命令执行前先加载该技能）。
- 正文用 `$ARGUMENTS` 接收参数。
- 示例：`apps/zcode-cli/packages/zcode-site-plugin/commands/site-badge.md`。

### 3.3 子代理 Agent

- 默认目录 `agents/*.md`，也可在清单 `agents` 声明额外目录。名称取 frontmatter `name`，缺省取文件名。
- 加载为 `<插件名>:<代理名>`，无冲突时另有裸名别名。
- frontmatter `permissionMode` 只能收紧：子会话取父会话与声明值中更严格的一个，`bypassPermissions`、`dontAsk` 不生效（`plugin-compat.md`「Agents」）。
- 只有描述、没有源文件的对象声明不会加载。

### 3.4 MCP 服务

```json
"mcpServers": {
  "hello-notes": {
    "type": "stdio",
    "command": "node",
    "args": ["${ZCODE_PLUGIN_ROOT}/mcp/server.mjs"],
    "cwd": "${ZCODE_PROJECT_DIR}",
    "env": { "HELLO_NOTES_DATA": "${ZCODE_PLUGIN_DATA}", "HELLO_NOTES_MAX": "${user_config.maxNotes}" }
  }
}
```

- 来源：插件根目录 `.mcp.json`（支持 Claude 的 `{ "mcpServers": {...} }` 包装）与清单 `mcpServers`，同名以清单为准。有 `command` 没 `type` 时按 `stdio`。
- **每个会话一个进程。** 多个会话会同时运行多份服务。共享文件或数据库时必须处理并发：加锁、原子替换，或用支持并发的存储。`"isolation": "workspace"` 只对官方市场插件生效（`plugin-compat.md`「MCP」）。
- **stdout 只输出协议消息，调试日志写 stderr。** 往 stdout 打日志会破坏 stdio 协议（`UI_PLUGIN.md`「常见问题定位」）。
- 业务错误放进工具结果（`isError: true` + 可读原因），让模型能读到并处理；协议错误才用 JSON-RPC error。
- 工具应当带 `inputSchema`（JSON Schema，`additionalProperties: false`）、清楚的 `description`，只读工具标 `annotations.readOnlyHint`，删除类标 `destructiveHint`。
- 工具调用走会话的权限与审批，插件不要假设调用会立即执行。
- 第三方插件的 `command: "node"` 用的是用户 `PATH` 里的 Node；只有内置官方插件会被改写到宿主自带的运行时（`plugin-compat.md`「Trust And Side Effects」）。README 必须写明运行时要求，或把服务编译成不依赖外部运行时的形式。
- 正式插件推荐用官方 SDK（插件仓库锁定 MCP 服务 SDK `1.29.0`），打包进 `dist/`，不依赖安装目录的 `node_modules`。
- 插件变更后，当前会话不会热加载；新会话才看到新的工具集。

### 3.5 Hook

```json
{
  "description": "...",
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume|clear|compact",
        "hooks": [{ "type": "command", "command": "node \"${ZCODE_PLUGIN_ROOT}/hooks/session-start.mjs\"", "timeout": 10 }]
      }
    ]
  }
}
```

来源：`docs/plugin-hooks-compat.md`、`apps/zcode-cli/docs/design/v2/hooks.md`。

- 位置：`hooks/hooks.json` 自动加载；清单 `hooks` 只做补充，不要再指向同一个文件（会记诊断并跳过）。未知事件记 warning，不阻断加载。
- 类型：`command`（交给系统 shell，兼容 Claude）与 `process`（`command` + `args[]`，不经 shell）。字段 `timeout`（秒）或 `timeoutMs`、`statusMessage`、`async`。
- `async: true` 是后台执行，stdout 不能阻断、改输入或注入上下文。
- 执行环境：注入 `ZCODE_PLUGIN_ROOT`、`ZCODE_PLUGIN_DATA`、`ZCODE_PLUGIN_ID`、`ZCODE_PLUGIN_NAME`，以及 `CLAUDE_PLUGIN_ROOT`、`CLAUDE_PLUGIN_DATA`；子进程继承 Agent 进程环境。
- 输入：stdin 是 JSON，基础字段 `hookEventName`、`sessionId`、`turnId`、`cwd`、`mode` 等，同时带 Claude 的 snake_case 别名（`tool_name`、`tool_input`、`tool_response`……）。
- 输出：`{ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": "..." } }`；也接受顶层 `additionalContext`。不注入上下文时输出空 stdout。
- `SessionStart` 的 `source`：`startup`、`resume`、`fork`、`clear`、`compact`。每次压缩都会再触发 `compact`。
- 用户、项目 hooks 先执行，插件 hooks 后执行。
- 准则：Hook 应当快、幂等，失败时写 stderr 并以 0 退出，不要因为插件自身故障阻断会话；`hooks/` 下的脚本在 macOS/Linux 需要可执行位；Windows 上路径含空格，命令里给路径加引号。

### 3.6 UI Plugin（MCP Apps）

来源：`UI_PLUGIN.md`。插件的 MCP 服务提供 HTML 资源，桌面端在沙箱里渲染。

- 资源：服务注册 `ui://<plugin>/<page>.html`，MIME 为 `text/html;profile=mcp-app`。
- 工具结果带页面：工具定义 `_meta.ui.resourceUri`；要在侧栏面板打开，再加 `_meta.ui.surface: "<surface id>"`，并在清单声明：

```json
"ui": { "surfaces": [{ "id": "editor", "title": { "zh-CN": "编辑器", "en-US": "Editor" }, "server": "app", "resourceUri": "ui://my-panel/editor.html", "availability": "session" }] }
```

- 可见性：`_meta.ui.visibility: ["model", "app"]` 模型与页面都能调用；只给页面用的工具写 `["app"]`。
- 页面 SDK：官方 `@modelcontextprotocol/ext-apps`（插件仓库锁定 `2.0.0`），不需要 ZCode 专用 SDK。每个活页面只建一个 `App`；**先注册事件，再 `connect()`**；连接后按 `getHostCapabilities()` 启用功能，不按宿主版本号猜。官方 `App` 与 `window.zcode` 别名二选一，不要混用。
- 对话协作：`updateModelContext` 只给下一轮附加上下文（输入区可见、可删），`sendMessage` 才发消息。
- 数据归属：业务数据由插件服务持有（数据目录里的文件或数据库）；`widgetState` 只是视图快照，不能代替持久存储。
- 主题：宿主在 `<html>` 预置 `data-theme`，样式按它写，首帧就是正确主题（`docs/plugins/plugin-ui-initial-theme.md`）。
- 资源随包提供：字体、脚本、WASM 不走 CDN，外部访问受资源 CSP 限制。
- 上限：HTML 资源 16 MiB；页面资源读取 8 MiB；初始工具结果 `structuredContent` 64 KiB、`content` 32 KiB、页面元数据 16 KiB，超限字段被省略。
- 范围：交互页面只在 **ZCode Desktop 本机工作区**；Web、手机与远程工作区只显示普通工具记录。
- 向 `zcode-plugins` 提交 PR 时，必须在模板里声明插件类型（UI Plugin / 普通插件 / 不适用）和清单 `name`。

---

## 4. 扩展（Extension）详解

来源：`docs/plugins/extension-host.md`（下文 § 指该文档章节）、`packages/shared/src/extension-host/`、`packages/plugin-api/`。

### 4.1 运行模型

```text
Electron Main ──┬── Window Host（业务服务，extensions-service 是插件访问 App 的唯一入口）
                └── 扩展进程（utilityProcess，全 App 一个，所有扩展同进程）
扩展 ctx ──call / subscribe──► Window Host 能力网关：查表 → 校验 → 声明 → 授权 → 审计 → 分派
```

- 所有扩展运行在同一个进程，没有按插件隔离（§2、§7.3）。
- 扩展只在桌面本机运行。Web、手机远控没有插槽和扩展视图；远程工作区的插件不运行扩展代码。
- 扩展没有工作区级别：只认**用户级启用**。工作区级启用只控制技能、MCP 等会话组件（§13）。
- 扩展进程只拿到环境变量白名单（`PATH`、`HOME`、`LANG` 等），代理与证书跟随设置页注入（§12.1）。

### 4.2 清单 `extension`

```json
"extension": {
  "engines": { "zcode": "^1.4.0" },
  "main": "./dist/extension.js",
  "activationEvents": ["onAvailable"],
  "grants": ["sessions.read"],
  "protocols": { "sessions": 1, "rows": 4 },
  "contributes": {
    "commands": [{ "id": "open-notes", "title": { "zh-CN": "打开笔记", "en-US": "Open notes" } }],
    "views": [{ "id": "notes", "title": { "zh-CN": "笔记", "en-US": "Notes" }, "icon": "file-text", "scope": "app" }]
  }
}
```

| 字段 | 规则（`packages/shared/src/extension-host/manifest.ts`） |
| --- | --- |
| `engines.zcode` | 必须。只支持 `^x.y.z` 或精确版本，主版本必须与宿主一致 |
| `main` | 相对插件根目录，不能用 `../` 跳出；没有时只有静态声明 |
| `activationEvents` | `onAvailable`、`onCommand:<id>`、`onView:<id>`；后两种由清单自动推导 |
| `grants` | 需要用户授权的档位：`sessions.read` < `sessions.write` < `sessions.fullAccess`，以及 `notifications` |
| `protocols` | 读会话投影所按的协议版本 |
| `contributes.commands` | `{ id, title }` |
| `contributes.views` | `{ id, title, icon?, scope? }`；`scope: "app"` 时标签跨会话、工作区保留 |

- id 用小写字母、数字、`.`、`_`、`-`，1–64 字符；全局 id 是 `<插件 id>/<id>`。
- `title` 是字符串（1–80 字符）或按语言的映射，例如 `{ "zh-CN": "...", "en-US": "..." }`。
- 校验分两步：先只读 `engines.zcode`，不兼容判 `incompatible`；兼容后按**严格对象**校验整个 `extension`，未知字段判 `invalid` 并给出字段路径。两种状态只影响扩展，不影响插件的其他组件。
- 有扩展时，插件根目录的 `package.json` 必须声明 `"type": "module"`，扩展进程按 ESM 加载 `main`。

### 4.3 入口与 `ctx`

```ts
import type { ExtensionContext } from "@zcode-dev/plugin-api";

export async function activate(ctx: ExtensionContext): Promise<void> {
  ctx.commands.register("open-notes", (call) => ctx.views.open("notes"));
  ctx.slots.update("notes-count", { text: "笔记 3", tooltip: "点击打开笔记" });
}
export function deactivate(): void {}
```

本地部分（扩展进程内完成）：

| 成员 | 说明 |
| --- | --- |
| `ctx.extension` | `{ id, version, path, dataPath }`；`dataPath` 与 MCP/Hook 的 `${ZCODE_PLUGIN_DATA}` 是同一个目录，激活前已建好 |
| `ctx.log.info/warn/error` | 进扩展日志控制台与日志文件；在插件上下文里的 `console.*` 也会归到本插件 |
| `ctx.commands.register(id, run)` | `run(call)` 收到 `{ scope, args? }`，`scope` 由宿主补全 |
| `ctx.slots.update(itemId, patch, scope?)` | 插槽动态值，见 4.4 |
| `ctx.views.register(id, def)` / `ctx.views.open(id, scope?)` | 扩展视图，见 4.5 |

能力部分（经 Window Host 执行，表里没有的能力就不存在，`packages/shared/src/extension-host/capabilities.ts`）：

| 能力 | 档位 | 用途 |
| --- | --- | --- |
| `workbench.visibleSessions` / `onDidChange` / `startDraft` | 无 | 屏幕上的会话；开一个预填文字的新草稿 |
| `env.get` / `onDidChange` | 无 | App 界面语言 |
| `settings.get` / `onDidChange` / `update` | 无 | 本插件自己的设置（含敏感值） |
| `context.get` / `onDidChange` | 无 | 会话的 context 组成 |
| `models.onDidGenerate` / `list` | 无 | 生成速率；已配置模型 |
| `views.open` | 无 | 打开视图 |
| `grants.request` | 无 | 从视图请宿主弹授权框（只能是清单声明过的档位） |
| `notifications.show` | `notifications` | 系统通知，每插件每分钟 1 条、每天 20 条，窗口有焦点时不弹 |
| `sessions.listProjects` / `listSessions` / `readSession` / `waitSessions` / `readRows` / `onDidChangeList` / `onDidChangeConversation` / `onDidChangeRows` | `sessions.read` | 读会话 |
| `sessions.createSession` / `forkSession` / `sendToSession` / `interruptSession` / `renameSession` / `openSession` / `setSessionArchived` / `setSessionPinned` | `sessions.write` | 写会话 |
| `sessions.onDidChangeInteractions` / `resolveInteraction` / `setPermissionMode` | `sessions.write`（切到 yolo 需 `sessions.fullAccess`） | 只限插件自己项目里的会话：回答审批与提问、切换权限模式 |
| `context.setCompactionPolicy` / `getCompactionStatus` | `sessions.write` / 无 | 1.5.0 新增，请求次数压缩策略 |

`ctx` 规则（§7.1）：

- 注册、更新、打开的 id 必须在清单声明过，否则抛 `not-declared`。
- 所有注册与监听返回 `Disposable`，停用时自动回收；跨进程调用一律返回 Promise。
- `ctx` 冻结，停用后再调用抛 `disposed`。不要调用 `process.exit`。
- 订阅可带最后一个参数 `onError(error)`；准入错误（`not-declared`、`not-granted` 等）会结束这次订阅。
- **激活是事务**：`activate` 抛错或超过 10 秒，激活期间的注册全部丢弃，扩展进入 `failed`，本次扩展进程内不再激活（§12.2）。初始化里的可失败调用要自己 catch。
- 错误按 `error.code` 判断，不按错误文本：`not-declared`、`invalid-input`、`disposed`、`host-unavailable`、`internal`、`not-granted`、`incompatible`、`forbidden`、`unavailable`、`conflict`、`cancelled`、`limit-exceeded`。
- `env.get` 在 Renderer 还没报告语言时抛 `host-unavailable`，之后 `env.onDidChange` 会补上。Window Host 断开时能力调用报 `host-unavailable`，重连后宿主自动重新订阅。
- 状态同步用事件加修订号，不要轮询（§3.4、§4「禁止出现的模式」）。

类型包：`@zcode-dev/plugin-api` 只有类型，必须用 `import type`（`packages/plugin-api/README.md`）。四个入口：根（ctx、作用域、视图、错误码）、`/manifest`、`/sessions`、`/protocol-v4`。能力的入参与返回用 `ExtensionCapabilityInput<"…">` / `ExtensionCapabilityOutput<"…">` 取。截至本文，该包**未发布到 npm**（`npm view` 返回 404），需要按 ZCode 源码做类型检查，见示例的 `tsconfig.json`。

### 4.4 插槽 `slots`

插槽是壳层预留的位置，扩展只提供数据，样式由壳层决定，不接受插件的 HTML、SVG 或样式（§2）。插槽目录唯一定义在 `packages/shared/src/extension-host/slots.ts`：

| 插槽 | 位置 | 接受的 target | 作用域 | 每插件上限 |
| --- | --- | --- | --- | --- |
| `composer.status` | 输入框工具栏，用量圆环左边；只在设置了 `text` 时显示 | command | 会话 | 1 |
| `sidePane.launcher` | 右侧「新标签页」启动页的「扩展」分区 | view | 工作区 | 5 |
| `nav.primary` | 左侧导航「插件市场」下方 | view、surface | App | 1 |
| `file.viewer` | 打开文件时按扩展名选查看器，条目带 `fileExtensions` | view、surface | 工作区 | 5 |
| `composer.mention` | 输入框 `@` 面板的一个分组 | command、tool | 会话 | 3 |

```json
"slots": {
  "composer.status": [{ "id": "notes-count", "icon": "file-text", "target": { "command": "open-notes" } }],
  "composer.mention": [{ "id": "mention-notes", "title": "Notes", "target": { "command": "search-notes" } }]
}
```

- 条目 `{ id, target, title?, icon?, order? }`，严格校验；`target` 只能有一个键：`view`、`command`、`surface`（`ui.surfaces[].id`）、`tool`（插件 MCP 工具名）。
- 条目 `id` 在插件内跨插槽唯一。超上限、重复 id、target 不被接受或引用未声明的视图/命令时，该条目不可用（启动页显示「清单非法」与字段路径），插件其他条目照常。未知插槽 id 被忽略。
- 动态值 `slots.update(itemId, { text?, tooltip?, visible?, badge? }, scope?)`：`text` ≤ 40 字符，`tooltip` ≤ 200 字符，超出抛 `invalid-input`；字段传 `null` 表示清除。`badge` 是正整数或 `"dot"`，目前只有 `nav.primary` 渲染。
- 作用域：`"app"`（缺省）、`{ workspace }`、`{ sessionId }`；渲染时按 会话 > 工作区 > App 逐字段合并。动态值只在扩展进程内存里，进程重启后要重新设置。
- `composer.mention` 的命令收到 `args.query`，返回候选项数组：`{ id, label ≤120, description? ≤500, icon?, insertText ≤4000 }`，最多 50 项。选中后 `insertText` 原文进入消息。
- 图标必须是白名单里的 Lucide 名，否则显示通用插件图标（`packages/ui/src/extension-slots/components/extensionIcons.ts`）：`activity bell bot chart-bar chart-pie pie-chart clock cpu database eye file-text gauge git-branch git-merge git-pull-request globe info layers list log-in log-out message-square puzzle sparkles terminal timer zap`。

### 4.5 扩展视图

扩展视图是一个 MCP App 页面，以侧栏标签打开，不依赖会话。后端是扩展进程里的 MCP server（§8）。

```ts
ctx.views.register("notes", {
  entry: "./dist/view.html",                    // 相对插件根目录，每次打开时读取
  onDidOpen(view) { views.add(view); view.onDidClose(() => views.delete(view)); },
  tools: {
    snapshot: { description: "...", inputSchema: { type: "object", properties: {} }, run: () => state() },
  },
  resources: {
    "ui://hello-notes/state": { mimeType: "application/json", read: () => JSON.stringify(state()) },
  },
});
// 数据变了：view.notify("ui://hello-notes/state")，只发给订阅了该 URI 的页面
```

- 写法一（上例，宿主帮手）不依赖 MCP SDK，`inputSchema` 是普通 JSON Schema。写法二返回自己的 `McpServer`，注册工具时 `inputSchema` 必须是 Standard Schema（如 zod），传裸 JSON Schema 会抛错。
- 页面资源固定在 `ui://<插件 id>/<视图 id>`，清单不写。
- 页面经 `window.zcode`（或官方 `App`）调用本视图的工具与资源，不能直接调用 `ctx`。
- 推荐模式：资源只作「有变化」的信号，页面订阅它，收到 `resources/updated` 后重新调快照工具；同一时刻只有一次在途请求，期间的通知合并。
- 页面不能加载插件目录里的其他文件：脚本与样式内联进 HTML，或打包成单文件（§11 构建说明）。
- 视图实例在 `onDidOpen` 登记、`onDidClose` 移除。扩展进程换代后旧实例全部失效，标签按新代际重建。

### 4.6 授权与会话操作

- 用户授权才是边界：清单声明档位，用户在授权对话框同意；未授权时扩展照常激活，调用报 `not-granted`，启动页显示「需要授权」。插件可用 `ctx.grants.request()` 从视图请求授权（§17.7）。
- 插件更新：权限没变多不再询问；变多回到待授权；变少自动收窄。
- 插件发的消息带来源，桌面与手机显示「来自插件 X」，写操作进审计日志 `~/.zcode/v2/extensions/audit/`（§17.8）。
- `createSession` 不指定项目时，会话放进插件自己的项目（目录是 `<dataPath>/workspace`），插件可以先在里面写好 `AGENTS.md` 再建会话（§17.4）。
- 写动作支持 `requestId` 幂等：结果不明时用同一个 `requestId` 重试。
- 上限：每插件同时在途的 wait 最多 4 个；会话订阅每插件 8 个、全局 32 个；`readRows` 每页 200 行；单个事件超过 1 MiB 改推 `stale`，用 `readRows` 补读（§17.5）。
- 回答审批的结果以订阅里交互消失时的会话状态为准，不要用 `accepted` 判断「是我批准的」（§17.12）。

### 4.7 生命周期与调试

- 激活时机：`onAvailable` 在插件第一次出现在清单里时（App 启动、安装、启用、重新加载后）；`onCommand`、`onView` 在首次执行命令或打开视图时。
- 清单变化（升级）后，已激活的扩展会触发计划重启；开发时用命令中心「重新加载扩展」代替重启 App。
- 崩溃预算：5 分钟内自动重启 3 次（退避 1s、2s、4s），超出后停止，启动页显示「扩展已停止」。主线程卡死 15 秒会被判卡死并杀掉。
- 退出：所有扩展的 `deactivate` 共用 1 秒预算，不要把唯一的保存操作留到这里。
- 日志：启动页「扩展日志」或命令中心「打开扩展日志」，可按插件、级别过滤；文件在 `~/.zcode/v2/logs/<日期>.log`，前缀 `[extension-host]`。

---

## 5. 安全与信任

必须让使用者知道的事实：

1. **启用插件即授予执行本地代码的能力。** 已启用插件的 `command` Hook 与 MCP 服务以用户身份运行，Hook 子进程继承 Agent 环境变量；当前没有逐插件的 Hook 授权（`docs/plugin-hooks-compat.md`「信任边界」）。
2. **扩展之间没有隔离。** 一个插件可以冒充另一个插件调用网关；授予任一扩展的权限，任何已启用的扩展在技术上都能使用（§7.3）。敏感设置值同理。
3. 非官方市场在添加时有风险确认；项目目录声明的插件目录（项目配置 `plugins.dirs`）要用户在设置里逐个信任（`docs/plugins/workspace-plugin-dir-trust.md`）。

插件作者准则：

- 申请最小权限：能不声明 `grants` 就不声明；只读就只申请 `sessions.read`。`sessions.fullAccess` 只在确实需要把会话切到完全访问时申请。
- 密钥放 `sensitive` 的 `userConfig`、环境变量或系统凭据库，不写进代码、清单、日志或笔记类数据。
- 日志不记录凭据、提示词、用户文档全文与路径中的个人信息。
- 页面里的用户数据用 `textContent` 渲染，不拼 HTML；页面 CSP 默认 `default-src 'none'`，按需放开。
- 文件操作限定在工作区与插件数据目录，校验路径不越界；覆盖用户文件要明确确认。
- 删除类工具标 `destructiveHint`，并在技能里要求先确认。
- 带自动化行为（自动发消息、改会话模式、后台写文件）的功能默认关闭，由用户在设置里开启。
- 插件不要直接修改 `grants.json`、`config.json`、安装缓存等宿主文件。

---

## 6. 版本与兼容

来源：`docs/plugins/plugin-publishing.md` §3。

- 插件版本 `version`：每次分发内容变化都递增，清单、`package.json`、市场条目三处一致。同版本重装只在开发时重新复制。
- 插件 API 版本 `EXTENSION_API_VERSION`（`packages/shared/src/extension-host/manifest.ts`）不是 App 版本。只有带扩展的插件声明 `extension.engines.zcode`；只有 MCP Apps 页面的 UI 插件目前不声明。
- 兼容判断：主版本相同，且宿主版本不低于范围下限。`^1.2.0` 在宿主 `1.4.0` 上兼容；`^1.5.0` 在 `1.4.0` 上不兼容（需要更新 ZCode）；`^1.4.0` 在 `2.0.0` 上不兼容（需要插件作者更新）。
- 下限写你用到的最高能力所在的版本。上架市场时，构建检查要求下限不低于构建所用类型包的精确版本（§3.5）。
- 各版本新增：`1.1.0` 授权档位与会话读；`1.2.0` 会话读连接、`dataPath`、app 作用域视图、`models.list`、导航标记、`grants.request`、系统通知；`1.3.0` 会话写动作；`1.4.0` 回答审批与提问、切换权限模式、`sessions.fullAccess`；`1.5.0` 请求次数压缩策略。
- 宿主侧定版：新增能力或可选字段升 minor；删除或改变含义升 major；只修类型升 patch。新版插件不兼容时，商店显示「需要更新 ZCode」，已装旧版不提示更新，照常运行。
- 读会话投影的插件在 `protocols` 声明版本（`sessions: 1`、`rows: 4`），对不上时报 `incompatible`。
- **插件自身版本与宿主 API 版本分开管理。** 插件版本使用 `MAJOR.MINOR.PATCH`：兼容性破坏（配置/数据格式、权限要求、已有行为或支持范围不兼容）升 MAJOR；向后兼容的新能力升 MINOR；兼容性修复、文档与小幅体验修正升 PATCH。`0.x` 仍按同一规则记录，不以“尚未 1.0”为由省略记录。
- 任何进入市场分发的插件内容变更（代码、清单、UI、README、构建产物或市场展示信息）都必须递增插件版本，并同步 `.zcode-plugin/plugin.json`、`package.json`、`plugins/marketplace.json`。不要重用已发布版本号。
- 每个插件目录必须维护 `CHANGELOG.md`，每次分发更新新增一条最新版本记录；不得只写“修复若干问题”。记录日期、上一版 → 新版、可核实的提交/tag（没有就注明未打 tag）、新增/变更/修复/移除/破坏性变化、宿主 API 与运行时要求、权限和配置变化、迁移与回滚影响、验证命令及真实结果、未验证项目和已知限制。不得把 mock 测试写成宿主验收。
- 无法核实的旧版本历史只说明“未追溯/无记录”，不补造日期、提交或功能；新规范从首次可验证的版本开始执行。

---

## 7. 市场、安装与分发

### 7.1 市场目录 `marketplace.json`

放在市场根目录（也支持 `.claude-plugin/marketplace.json`，此时 `source` 相对 `.claude-plugin` 的父目录解析）：

```json
{
  "name": "dev-my-market",
  "plugins": [
    {
      "name": "hello-notes",
      "source": "./hello-notes",
      "version": "0.1.0",
      "description": "...",
      "displayName": "Hello Notes",
      "displayName_i18n": { "zh-CN": "Hello Notes · 快速笔记" },
      "description_i18n": { "zh-CN": "..." },
      "category": "developer-tools",
      "keywords": ["notes"],
      "componentTypes": ["extension"],
      "extensionSummary": { "engines": { "zcode": "^1.4.0" }, "grants": [] }
    }
  ]
}
```

- 展示名与多语言元数据放在市场条目，不放清单。常用 `category`：`developer-tools`、`productivity`、`utilities`、`legal`、`template`、`finance`、`other`。图标用可访问的 HTTPS 地址，没有就省略。
- 带扩展的插件在 `componentTypes` 加 `"extension"`，并写 `extensionSummary`（没有 `grants` 时写 `[]`，不省略）；有 UI 页面的加 `"ui"`。商店据此在安装前显示「含常驻代码」与申请的权限。
- 本地开发市场名用 `dev-` 前缀，之后沿用同一个名字；同名不同源会冲突，不要重复创建多个安装身份。官方市场名是保留名。
- 可选 `regions: ["cn" | "global"]` 只影响商店展示。

### 7.2 本地开发闭环

来源：`docs/plugin-creator.md`「本地 dev 市场闭环」、plugin-creator 技能的 `installing-and-updating.md`。

```text
源码目录（你维护） → 构建与校验 → marketplace.json
   → 插件市场 → 添加 → 添加插件市场（粘贴市场根目录）
   → 个人 → <市场名> → 安装 → 新建任务试用
修改后：递增版本 → 市场源里「刷新该市场」 → 插件详情「更新」 → 新任务验证
```

- 粘贴的是含 `marketplace.json` 的市场根目录，不是单个插件目录。远程或手机场景用目标 Host 上的路径。
- 源码、市场副本、安装副本是三个位置。源码修改不会热加载；刷新市场只更新目录，安装副本要「更新」才变。
- 开发者也可以用 CLI（与桌面使用同一份 `~/.zcode` 配置）：

```sh
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins validate <插件目录> --json
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins marketplace add <市场根目录> --scope user
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins install <name>@<市场名> --scope user
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins list --json
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins uninstall <插件 id> --force
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins marketplace remove <市场名>
```

  注意：这些命令写的是当前用户的真实配置。本次实测在 Git Bash 里设置 `ZCODE_DATA_BASE_DIR` 没有让 CLI 改用隔离目录，安装仍写进了 `~/.zcode/cli`。要隔离测试，用单独的系统用户或虚拟机，或测试后用 `uninstall` 与 `marketplace remove` 清理（卸载后 `cache/<市场名>`、`marketplaces/<市场名>` 目录可能残留，需手动删除）。
- 不要手工编辑 `known_marketplaces.json`、`installed_plugins.json`、安装缓存或授权记录。

### 7.3 发布到官方 / 测试市场

来源：`plugin-publishing.md` §3.4、§6、§8，`UI_PLUGIN.md`「两个仓库分别负责什么」。

- 插件源码在市场仓库 `zcode-plugins`：带扩展或 UI 的插件源码放 `ui-plugins/<名字>`，安装产物在 `plugins/<名字>`，`dist/` 由构建复制，不入库。
- 源码包 `package.json` 里 `@zcode-dev/plugin-api` 写精确版本（不写 `^`、`~`）；`engines.zcode` 下限不能低于它。
- 打包时检查 `extension.main` 指向的文件存在。
- 顺序：宿主改动合入 → 发布对应类型包 → 可先上测试市场（`staging` 分支，`zcode-plugins-test`）→ ZCode 正式版发出 → 正式市场（`main` 分支，`zcode-plugins-official`）。正式市场不能早于 ZCode 正式版。
- 带扩展的插件只做构建与清单校验，上架前人工验收：从测试市场安装，启用、授权，走主流程，深浅主题、中英文各看一遍。
- PR 必须声明插件类型与清单 `name`（3.6）。

### 7.4 插件版本升级与记录

1. 先确认这次变更属于 MAJOR、MINOR 还是 PATCH，并在插件 `CHANGELOG.md` 写明影响；涉及默认关闭、权限、用户配置、持久化数据或兼容范围的变化要单独说明。
2. 同步递增 manifest、`package.json` 和同一个本地/发布市场条目的版本，保留市场名、插件名和来源身份；构建检查应拒绝缺少条目、版本不一致或 changelog 未记录当前版本的状态。
3. 按第 8 节执行可用的清单、构建产物、类型、入口逻辑和页面检查。日志只写真实执行的命令与结果；未运行的类型检查、宿主联调、授权、真实模型/压缩流程明确标成“未验证”。
4. 更新当前行为说明与试用提示，确认不会把 mock 验证描述为真实宿主结果；对不兼容设置或迁移给出升级步骤与可执行回滚约束。
5. 本地测试市场：构建/校验 → 刷新原市场源 → 插件详情点“更新” → 新建任务验收。市场刷新不等于已安装副本更新。

---

## 8. 测试与验证

分层验证，每层说明它能证明什么（`UI_PLUGIN.md`「分层验证」）：

| 层次 | 方法 | 能证明 |
| --- | --- | --- |
| 清单 | `zcode plugins validate --json`；构建脚本自检（名称、版本、路径、插槽引用、图标白名单） | CLI 能解析清单、组件路径存在 |
| 扩展清单 | 用宿主的 `resolvePluginManifest` 校验（示例 `test/host-manifest.mts`） | `extension` 与 `slots` 在 Window Host 的 zod 规则下可用 |
| 类型 | `tsc`，按 `@zcode-dev/plugin-api` | `ctx` 用法与宿主契约一致 |
| MCP 服务 | 起子进程走 stdio：initialize、tools/list、tools/call、错误分支 | 协议握手、工具结果、stdout 干净 |
| Hook | 喂 stdin JSON，检查 stdout 与退出码 | 输出格式、失败不阻断 |
| 扩展入口 | 用假 `ctx` 调 `activate`，断言命令、插槽值、视图工具 | 扩展逻辑，不含跨进程行为 |
| 页面 | 插件仓库 `pnpm test:pages`（官方 App/AppBridge 握手） | 页面通信 |
| 桌面联调 | 从本地市场安装后在新任务手动走一遍；主仓库 `node packages/desktop/scripts/mcp-apps-host-e2e.mjs` | 真实宿主、沙箱与会话 |

不同层的结论不能互相替代：假 `ctx` 测试不能证明跨 RPC 行为，CLI 校验不检查扩展与插槽，安装成功不代表能力可用。

---

## 9. 常见问题

| 现象 | 先检查 |
| --- | --- |
| 插件市场找不到插件 | 粘贴的是否是市场根目录；`marketplace.json` 条目的 `source` 相对路径；CLI 与桌面是否同一份配置 |
| 改了代码没变化 | 是否递增版本、刷新市场并「更新」；是否在新会话里试；扩展是否需要「重新加载扩展」 |
| MCP 工具不出现 | `plugins list --json` 的 `diagnostics`、`mcpServerNames`；变量缺失会停用该服务；系统 `PATH` 里有没有 `node` |
| 工具调用报协议错误 | 服务是否往 stdout 打了日志 |
| 启动页显示「清单非法」 | 悬停看字段路径；`extension` 里拼错的字段会直接判 `invalid` |
| 启动页显示「版本不兼容」 | `engines.zcode` 高于宿主的插件 API 版本，或主版本不同 |
| 扩展状态 `failed` | `activate` 抛错或超过 10 秒；看扩展日志 |
| 输入框状态位不显示 | `composer.status` 只在设置了 `text` 时显示；工具栏窄时插件条目最先收起 |
| 图标显示成拼图 | 图标名不在白名单 |
| 会话能力报 `not-granted` | 清单声明了档位但用户没授权；`sessions.write` 的旧授权在 1.4.0 后要重新确认 |
| 页面握手两次或初始内容为空 | 是否创建了两个 App，或混用了官方 App 与 `window.zcode`；是否在连接前注册了事件 |
| 「引用」后没有发消息 | `updateModelContext` 只附加上下文，发消息用 `sendMessage` |
| 改名后出现两份安装 | 插件 id 变了，旧安装是独立的；先保留数据，再按需卸载旧的 |

---

## 10. 提交前检查清单

清单与结构

- [ ] 目录名 = 清单 `name`；`version` 在清单、`package.json`、市场条目三处一致且已递增；`CHANGELOG.md` 有当前版本的完整记录
- [ ] 只声明真实存在的组件；所有路径在插件根目录内；用 `${ZCODE_PLUGIN_ROOT}` 等变量定位文件
- [ ] 插件目录里没有 `node_modules`、密钥、个人数据；`dist/` 已构建且与源码一致
- [ ] `zcode plugins validate --json` 无诊断

组件

- [ ] 技能 `description` 写清用途与触发时机；正文给出工具全名
- [ ] MCP：stdout 只有协议消息；业务错误用 `isError`；工具有 schema 与 annotations；处理多会话并发
- [ ] Hook：快、幂等、失败以 0 退出；不重复声明 `hooks/hooks.json`
- [ ] UI 页面：先注册事件再 `connect()`；只用一种连接方式；按 `data-theme` 写样式；资源随包

扩展

- [ ] `engines.zcode` 下限与用到的能力一致；`package.json` 有 `"type": "module"`
- [ ] 只用 `import type` 导入 `@zcode-dev/plugin-api`
- [ ] `activate` 在 10 秒内完成，可失败的初始化自行 catch；`deactivate` 释放资源
- [ ] 插槽文字 ≤ 40、提示 ≤ 200；图标在白名单；条目 id 跨插槽唯一
- [ ] 用事件同步状态，没有轮询；按 `error.code` 处理错误
- [ ] `grants` 最小化；README 写明申请的权限与原因

体验与发布

- [ ] 中英文文案（`title` 映射、`env.locale`）；深浅主题都检查过
- [ ] README 写明运行时要求（如 Node 版本）、配置项、试用步骤与预期结果；changelog 记录真实验证结论和未验证项
- [ ] 上架前从测试市场人工验收；PR 声明插件类型与 `name`

---

## 11. 示例 hello-notes 说明

位置：[plugins/hello-notes](plugins/hello-notes)，市场目录 [plugins/marketplace.json](plugins/marketplace.json)（市场名 `dev-test5-plugin-demo`）。

| 文件 | 演示的规范 |
| --- | --- |
| `.zcode-plugin/plugin.json` | 全部组件的声明、变量、`userConfig`、`extension`、四个插槽 |
| `lib/notes-store.mjs` | 三个运行位置共用一份存储；文件锁 + 原子替换应对多会话 MCP 进程；`fs.watch` 感知外部写入 |
| `mcp/server.mjs` | 零依赖 stdio MCP；stdout/stderr 分离；`isError` 业务错误；annotations |
| `hooks/` | `SessionStart` 注入上下文；无数据时空输出；失败不阻断 |
| `skills/notes/SKILL.md`、`commands/note-summary.md` | 技能 frontmatter、工具全名、命令 `skills` 与 `$ARGUMENTS` |
| `src/extension.ts` | `activate` 事务内的容错、插槽动态值与 `null` 清除、`composer.mention` 候选、写法一视图、`onDidOpen`/`onDidClose`、设置与语言订阅、`nav.primary` 的 `badge` |
| `src/view.html` | `window.zcode` 页面：订阅状态资源、合并刷新、`data-theme` 首帧主题、`textContent` 渲染 |
| `build.mjs` | Node 24 类型剥离构建；清单、插槽、图标、版本一致性检查；`--check` 检测产物落后 |
| `test/smoke.mjs`、`test/host-manifest.mts` | 第 8 章的 MCP、Hook、扩展入口与宿主清单校验 |

本次执行过的验证（2026-11-28）：

| 验证 | 结果 |
| --- | --- |
| `node build.mjs`、`node build.mjs --check` | 通过 |
| `node test/smoke.mjs` | 通过：MCP 握手与三个工具、上限与空输入错误、未知方法 -32601、Hook 输出与空输出、扩展插槽与 `@` 候选、视图工具、跨进程删除后插槽刷新 |
| `npm run typecheck`（按 ZCode 源码类型） | 通过；故意写错插槽补丁字段时能报错 |
| `npm run validate:host`（宿主 `resolvePluginManifest`，API 1.5.0） | `extension: ok`，4 个插槽条目可用，`problems`、`ignored` 为空 |
| `zcode plugins validate --json` | `ok: true`，无诊断 |
| CLI 安装（`marketplace add` + `install` + `list --json`） | 识别出 1 个技能、1 个命令目录、MCP 服务 `plugin:hello-notes:hello-notes`、可运行的 `SessionStart` Hook，无诊断；之后已卸载并清理 |
| 桌面端真实运行（插槽、视图、Agent 调用工具） | **未验证**，需要按示例 README 的「安装与试用」在 ZCode Desktop 里走一遍 |

---

## 12. 调研中发现的问题

- `pnpm --filter @zcode-dev/plugin-api build` 在当前工作区失败：`packages/shared/src/zcode-protocol-v4/native-compaction.ts(102,51)` 报 `Cannot find name 'ownerCompactionPolicyRegistrationSchema'`。该文件是未提交的新文件。所以本示例的类型检查改用 `tsconfig` 的 `paths` 指向源码，没有用打包后的类型包。
- `plugins/save-xingchi-100` 的视图与插槽原使用 `shield-check`，该图标不在宿主白名单；已在 `0.1.2` 改为支持的 `activity`。
- `@zcode-dev/plugin-api` 在 npm 上不存在（`npm view` 返回 404）。仓库外的插件目前只能按 ZCode 源码做类型检查。
