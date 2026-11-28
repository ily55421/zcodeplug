# hello-notes：ZCode 插件开发示例

一个快速笔记插件，用一份笔记数据串起 ZCode 插件的五种组件。配套规范见 [../../ZCode插件开发规范.md](../../ZCode插件开发规范.md)。

| 组件 | 文件 | 用户看到什么 |
| --- | --- | --- |
| Skill | `skills/notes/SKILL.md` | 说「记一下……」时 Agent 知道该调哪个工具 |
| 斜杠命令 | `commands/note-summary.md` | `/note-summary [关键词]` 按标签汇总笔记 |
| MCP 服务 | `mcp/server.mjs` | 模型工具 `add_note`、`list_notes`、`delete_note` |
| Hook | `hooks/hooks.json`、`hooks/session-start.mjs` | 新会话、恢复、压缩后自动带上最近 5 条笔记 |
| 扩展 | `src/extension.ts`、`src/view.html` | 输入框「笔记 N」、`@` 面板「笔记」分组、左侧导航与启动页的「笔记」视图 |

```text
              ┌──────── CLI 按会话启动 ────────┐        ┌──── 扩展进程（全 App 一个）────┐
模型 ──工具──► mcp/server.mjs     hooks/session-start.mjs   dist/extension.js ──插槽/视图──► 界面
              └──────────────┬─────────────────┘        └──────────────┬─────────────────┘
                             ▼                                         ▼
                lib/notes-store.mjs（文件锁 + 原子替换）  ◄── fs.watch 感知外部写入
                             ▼
               插件数据目录 ~/.zcode/cli/plugins/data/<插件 id>/notes.json
```

- 三处代码读写同一个文件：MCP 与 Hook 通过 `${ZCODE_PLUGIN_DATA}`，扩展通过 `ctx.extension.dataPath`，两者是同一个目录。
- MCP 服务每个会话一个进程，所以写入要加锁（`lib/notes-store.mjs`）。
- 扩展用文件系统事件感知 MCP 的写入，不轮询。

## 要求

- ZCode Desktop，插件 API ≥ 1.4.0（`extension.engines.zcode` 为 `^1.4.0`）。扩展只在桌面本机工作区运行。
- 系统 `PATH` 里有 Node.js ≥ 24：第三方插件的 MCP 服务与 Hook 用 `node` 启动，宿主不替它们提供 Node。
- 无 npm 依赖，不需要 `npm install`。

## 开发命令

在本目录执行：

```sh
node build.mjs            # 校验清单并生成 dist/extension.js、dist/view.html
node build.mjs --check    # 只校验，并确认 dist/ 不落后于源码
node test/smoke.mjs       # 冒烟：MCP 协议与工具、Hook 输出、扩展入口（假 ctx）、跨进程写入感知
npm run typecheck         # 按 ZCode 源码里的 @zcode-dev/plugin-api 做类型检查
npm run validate:host     # 用宿主自己的 zod 规则校验 extension 与 slots
```

后两条依赖 ZCode 源码检出 `D:\code\ai\ZCode`（类型包还没发布到 npm）。检出在别处时，改 `tsconfig.json` 与 `package.json` 里的相对路径，`validate:host` 也可以把仓库路径作为参数传入。CLI 自带的清单校验：

```sh
node <ZCode>/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins validate <本目录绝对路径> --json
```

## 安装与试用

1. **插件市场 → 添加 → 添加插件市场**，粘贴市场根目录 `D:\code\test\test5\plugins`（含 `marketplace.json` 的目录，不是本插件目录），勾选风险确认后添加。
2. 在 **个人 → dev-test5-plugin-demo** 找到 **Hello Notes**，点击安装。完整插件 id 是 `hello-notes@dev-test5-plugin-demo`。
3. 新建任务后试用：
   - 发送「记一下：周五 18:00 是发布窗口，标签 ops」。预期：Agent 调 `add_note`，回复笔记 id；输入框工具栏出现「笔记 1」。
   - 发送 `/note-summary ops`。预期：按标签分组的汇总。
   - 在输入框输入 `@`，「笔记」分组里能搜到刚才的笔记，选中后插入 `[note n_…] 周五 18:00 …`。
   - 点击左侧导航的「笔记」，或输入框里的「笔记 1」：右侧面板打开笔记视图，可以添加、删除。
   - 再开一个新任务：会话开头带有最近笔记的上下文（Hook）。
4. 设置：**设置 → 插件 → Hello Notes → 选项** 可改笔记上限、是否在输入框显示笔记数。

修改代码后：`node build.mjs`，把 `.zcode-plugin/plugin.json`、`package.json`、`../marketplace.json` 三处的 `version` 一起递增，再在 **市场源** 里刷新该市场，然后在插件详情点 **更新**。只刷新市场不会更新已安装的副本。更新后宿主会为已激活的扩展安排一次扩展进程重启，没生效时用命令中心的「重新加载扩展」；MCP、技能、Hook 的改动在新会话生效。

安装时宿主会把整个插件目录复制到安装缓存（包括 `build.mjs`、`test/`）。所以不要在插件目录里放 `node_modules` 或大文件。
