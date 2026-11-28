# 会话统计底栏 / Session Statistics Footer

在 ZCode 对话底部显示一条紧凑摘要，点击后在侧面板打开当前会话的统计明细。明细参考用量面板布局：左侧标签、右侧数字、剩余上下文标题、细进度条和分组留白，支持明暗主题与中英文。

## 展示与精度

- 底栏：上下文用量/窗口、占用百分比、会话累计 Token、生成速度、会话工时、轮次及工具调用次数。宿主控制底栏样式，插件不能往该槽注入 CSS；文本不超过 160 字符，提示不超过 200 字符。
- 点击明细：查看精确整数、剩余上下文、当前轮输出、首段内容等待、模型与工具耗时、输入/输出/推理/缓存计数、模型请求/错误数，以及工具种类与调用数。视图绑定点击时的会话，不随另一个会话焦点切换而串数据。
- 数字统一用十进制 K/M 缩写（例如 195K、1.05M），明细下方保留整数。百分比和速度保留最多一位小数；工时显示到秒，明细同时保留毫秒。
- `≈` 表示估算：流式生成速度、缺少权威工时的墙钟回退、字符估算的上下文和工具定义。`≥` 表示耗时仅覆盖部分历史轮次，覆盖轮数会显示在明细。
- 上下文优先取 `providerContextTokens`；缺失才用 `estimatedTokens`。剩余 Token 和百分比都从同一来源计算，不混用 `freeTokens`。上下文超限时保留实际占用百分比，剩余量为零。草稿与最近请求会注明来源。
- 会话合计直接使用 `sessions.getTokenUsage().totalTokens`，不会再加上输出、推理或缓存。宿主输入是增量统计，缓存字段覆盖范围与输入不一致，因此 **不使用缓存/输入的比例冒充缓存命中率**。原始字段保留并标明口径。
- `activeMs` 为优先工时来源，运行中不再取墙钟与其较大值，以免把审批/输入等待算进去。缺失才回退到起止墙钟并标记估算。模型、工具、其他工时来自轮头原始字段；不推算可能重叠或覆盖不全的百分比。
- 当前 API 没有按轮完整输入/缓存、费用、独立网络耗时及完整命中率口径，这些值显示 `—`，不会编造。当前轮输出单独使用轮头的 `outputTokens`。
- 工具次数按 `toolCallId` 去重、种类按工具名去重。工具定义上下文是四类工具 schema 的 Token 估算之和，不含工具结果，不表示已调用工具贡献的精确上下文。

历史读取期间显示加载状态；读取失败、分页游标异常或订阅结束时保留刷新入口。可在明细点击刷新，或运行“刷新会话统计”命令恢复订阅。Token 查询合并并发刷新，日志重置时清理旧用量与速度；会话离开当前界面后明细明确提示不可见，不误报为已删除或已归档。

插件只申请 `sessions.read`，不读取宿主数据库、不调用私有遥测接口、不联网，不更改会话。Node >=24，ZCode 扩展 API ^1.5.0，sessions v1 / rows v4。

## 开发与验证

从仓库根目录运行：

```powershell
node plugins/session-statistics-footer/build.mjs
node plugins/session-statistics-footer/test/statistics.mjs
node plugins/session-statistics-footer/test/smoke.mjs
node plugins/session-statistics-footer/build.mjs --check
$env:ZCODE_SOURCE_ROOT = 'D:\path\to\ZCode'
node plugins/session-statistics-footer/typecheck.mjs
```

`@zcode-dev/plugin-api` 类型检查依赖本地 ZCode 源码及其已安装依赖；不会假定本仓库包含宿主的 `packages`。构建产物为 `dist/extension.js`、`dist/statistics.js` 与单文件 `dist/view.html`。构建同时验证清单、市场版本、资源、视图脚本语法和 CHANGELOG。

页面开发预览（**固定测试样例，不是真实会话数据**）：

```powershell
node plugins/session-statistics-footer/test/preview.mjs
```

打开终端打印的本地地址，可切换深浅色、280px 内容宽度、英文和不可用状态。测试使用模拟 ctx 和页面桥接；通过这些测试不等于已通过实际 ZCode 宿主的安装、视图路由和实时事件验收。

## 更新与试用

- 源码目录：`D:\code\test\test5\plugins\session-statistics-footer`
- 市场根目录：`D:\code\test\test5\plugins`
- 清单：`D:\code\test\test5\plugins\marketplace.json`
- 市场：`dev-test5-plugin-demo`
- 完整插件 ID：`session-statistics-footer@dev-test5-plugin-demo`
- 源码版本：`0.3.0`

已有该市场时，在“插件市场 → 齿轮 → 市场源”刷新 `dev-test5-plugin-demo`，再到“个人”找到“会话统计底栏”点击更新，确认版本 `0.3.0`。源码编辑不是安装副本的热更新。

首次添加时，打开“插件市场 → 添加 → 添加插件市场”，粘贴上面的市场根目录，再从“个人 → dev-test5-plugin-demo”安装。安装管理入口为“设置 → 插件”，保留原有启用/禁用选择。

更新后新建任务发送：“请计算 1 到 10 的平方和，并说明计算过程。”预期底栏出现摘要；点击后打开该会话明细；生成结束后最终速度不带估算符号，未知指标显示 `—`。继续发送一条消息、切换会话，检查轮次与用量更新且明细不串会话。

当前交付为本地源码、构建产物与市场清单；市场注册状态和现有安装版本未核实，插件更新与宿主内试用待手动完成。开发验证不自动注册市场、安装插件或修改安装缓存。
