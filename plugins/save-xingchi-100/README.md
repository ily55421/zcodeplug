# Save Xingchi 100

在 ZCode 主链请求接近本地轮数阈值时调用 **ZCode 原生会话压缩**。摘要借用专用模型，压缩后的普通请求继续使用主模型。

这是截图设计的 ZCode 适配版，不调用 Codex，不代表服务商真实剩余额度，也不保证服务商认可摘要后的额度重置。

## 要求

- 含请求轮数策略能力的 ZCode 插件 API **1.5.0 或更新的兼容版本**。
- 主模型实际使用 Responses 或 OpenAI Chat Completions 适配器，主模型与摘要模型均已在宿主配置。
- 用户主动开启功能并授予 `sessions.write` 会话访问权限。**自动化默认关闭**。

## 安装

先在仓库根目录构建并校验：

```sh
node plugins/save-xingchi-100/build.mjs
node plugins/save-xingchi-100/build.mjs --check
```

将含 `marketplace.json` 的仓库 `plugins/` 目录添加为本地市场根目录，然后在 **个人 → dev-test5-plugin-demo** 安装 **Save Xingchi 100**（插件 ID：`save-xingchi-100@dev-test5-plugin-demo`）。源码与安装副本不同；每次分发更新后刷新市场，再到插件详情执行“更新”。升级要求见 [`CHANGELOG.md`](CHANGELOG.md) 和仓库根目录《ZCode插件开发规范.md》。

## 配置

在 **设置 → 插件 → Save Xingchi 100 → 选项** 中填写：

| 字段                               | 值                                                    |
| ---------------------------------- | ----------------------------------------------------- |
| 自动轮数保护                       | 默认关闭；配置完毕后手动开启                          |
| client                             | `zcode`                                               |
| protocol                           | `responses`（默认）或 `chat-completions`              |
| providerId / modelId               | 主模型供应商 ID 和完整模型 ID，必须精确匹配           |
| compactProviderId / compactModelId | 已配置的摘要供应商和完整模型 ID                       |
| threshold / limit                  | 默认 `90 / 100`，满足 `1 <= threshold < limit <= 100` |

不要按 `/` 拆解模型 ID。可以在详情面板展开“查看已配置模型的精确 ID”核对。摘要模型需要容纳待摘要历史；失败不会静默改用其他模型。

点击输入框旁的轮数保护状态或侧栏启动器进入详情，再点击“授予会话访问权限”。保存设置后可点击“重试同步”。面板分别显示配置要求的协议与运行时报告的实际适配器协议，并给出校验、授权、状态或模型列表错误的说明和错误码。

## 注册、计数与恢复

插件激活时同时订阅工作区变化并主动读取 `visibleSessions()`。如果初始读取与订阅报告竞争，较新的工作区报告优先；当前策略只注册到最新报告中的工作区。曾注册的工作区单独记录，仅在停用、卸载、扩展失效或清理时撤销，不随历史报告无限增长。

`models.list()` 失败只产生诊断警告，不清除也不阻断语法完整的已配置策略；插件继续使用配置中的精确 ID 注册。列表成功但主模型或摘要模型 ID 不存在时则明确阻断，并撤销该插件此前注册的策略。模型列表不可用时，详情中的旧列表不会冒充当前列表。

计数由 CLI/runtime 持有，是当前压缩段内主链请求的本地计数，包含工具续轮；不是用户消息数。摘要、标题和独立子代理不混入主链。实际尝试、重试和恢复口径以宿主运行时合同为准。

只有真实原生 compact boundary 成功落盘才开始新计数段。失败、取消、历史不足跳过不清零；达到保护边界且不能压缩时明确阻塞，不悄悄继续。会话模型不会为摘要而切换，用户主动切模型的操作不会被旧压缩结果覆盖。

策略写入或状态读取失败时，快照标记 `statusStale`，插槽不再把缓存计数显示为当前值；详情明确标注“缓存计数（已过期）”并隐藏进度条。`getCompactionStatus()` 返回 `null` 表示没有可用的运行中 CLI 或宿主不支持该状态，不会一直显示“同步中”。修复配置、授权或宿主状态后点击“重试同步”。

策略按逻辑工作区隔离；停用、卸载、撤权或扩展失效后由宿主回收。插件不使用轮询，不读凭据，不直接连接内部 CLI。日志只记录模型数量、策略写入结果或错误码、状态读取结果或错误码等脱敏诊断，不记录错误原文、凭据或内部服务地址。

## 验证

源码 API 根目录配置：

- Windows 源码路径：`D:\code\ai\ZCode`
- 环境变量：`ZCODE_SOURCE_ROOT`
- Git Bash / POSIX 写法：`D:/code/ai/ZCode`

Git Bash：

```sh
node plugins/save-xingchi-100/build.mjs
node plugins/save-xingchi-100/build.mjs --check
ZCODE_SOURCE_ROOT="D:/code/ai/ZCode" npm --prefix plugins/save-xingchi-100 run typecheck
ZCODE_SOURCE_ROOT="D:/code/ai/ZCode" npm --prefix plugins/save-xingchi-100 test
```

Windows PowerShell：

```powershell
$env:ZCODE_SOURCE_ROOT = 'D:\code\ai\ZCode'
npm --prefix plugins/save-xingchi-100 run typecheck
npm --prefix plugins/save-xingchi-100 test
```

构建使用 Node 24 内建的 TypeScript 类型剥离，无运行时 npm 依赖。类型检查与页面 smoke 需要 `ZCODE_SOURCE_ROOT` 指向含 `packages/plugin-api`、`packages/shared` 和 `node_modules/jsdom` 的 ZCode 源码检出；不提供本地伪造 API 类型。运行时验收使用 mock Responses / Chat Completions 的低阈值连续执行两轮“主模型 → 摘要模型 → 主模型”。真实供应商调用和桌面宿主行为需要在 ZCode Desktop 中另行验证，不能由本地 fake `ctx` 测试替代。

新任务试用：配置并授权后，让主模型完成一个包含多次工具续轮的普通任务；预期输入框显示本地计数，达到阈值时出现原生压缩事件，摘要模型执行后后续普通请求仍显示主模型。
