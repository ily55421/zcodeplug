# 更新记录

本文件按插件版本倒序记录每次分发更新。旧版的逐版本历史无法从当前仓库核实，不追溯编造；自 `0.1.2` 起按根目录《ZCode插件开发规范.md》持续维护。

## [0.1.2] - 2026-11-28

### 新增
- 激活时读取宿主当前语言，避免初始状态在语言事件到达前固定显示英文。
- 详情页“重试同步”会重新发现可见会话；会话列表失败显示过期/不可用诊断，较新的 workbench 事件优先于较旧的异步读取。
- 将插件加入本地 `dev-test5-plugin-demo` 市场，并在构建检查中校验市场条目、权限、API 范围、图标与版本记录。
- 为项目补上逐版本升级记录规范与可移植 smoke/typecheck 入口。

### 修复
- 将不在宿主图标白名单中的 `shield-check` 替换为支持的 `activity`。
- 移除 smoke 测试对其他 `D:/code/ai/ZCode` checkout 的硬编码，测试路径改为相对当前仓库。
- 增加 locale、会话恢复、配置边界与清理失败的回归覆盖。

### 兼容性、权限与配置
- 需要 ZCode 插件 API `^1.5.0`，Node.js `>=24`。
- 继续申请 `sessions.write`；自动保护默认关闭；Responses / Chat Completions 配置项及默认轮数不变。
- 不更改用户配置格式，不创建插件自己的持久化数据；会话策略仍由宿主运行时持有。

### 升级与回滚
- 从本地市场安装/升级：刷新 `dev-test5-plugin-demo` 市场源，再在插件详情中执行“更新”；更新后新建任务验收。
- 本版本没有已知插件数据迁移步骤。更新前保留源码备份；若需回退，恢复旧源码时须使用市场可接受的更高版本号重新分发。桌面端回滚流程未验证。

### 验证
- `node plugins/save-xingchi-100/build.mjs`：通过，构建 `0.1.2` 产物。
- `node plugins/save-xingchi-100/build.mjs --check`：通过，生成文件与源码一致。
- `ZCODE_SOURCE_ROOT=D:/code/ai/ZCode npm --prefix plugins/save-xingchi-100 run typecheck`：通过，按 ZCode 源码 API 类型检查。
- `ZCODE_SOURCE_ROOT=D:/code/ai/ZCode npm --prefix plugins/save-xingchi-100 test`：通过，14 项 smoke 全通过，包含 JSDOM 页面测试。
- `node D:/code/ai/ZCode/apps/zcode-cli/packages/cli/dist/zcode.cjs plugins validate D:/code/test/test5/plugins/save-xingchi-100 --json`：`ok: true`，无诊断。
- ZCode Desktop 市场添加/安装/授权、深浅主题与真实 Responses / Chat Completions 连续压缩循环：未验证，需手动验收。

### 已知限制
- 本地 fake `ctx` 测试验证扩展策略适配逻辑，不证明宿主计数、真实请求重试口径、摘要写回或供应商额度重置行为。
- `@zcode-dev/plugin-api` 类型源未发布到 npm；独立 checkout 的类型检查需配置 `ZCODE_SOURCE_ROOT` 指向含 API 源码的 ZCode 仓库。

Source revision: 当前工作树（尚无 `0.1.2` tag）。
