# Agent Sessions

跨平台桌面客户端（Tauri 2 + Rust + React），把本机所有 AI 编程 agent 的会话集中在一处浏览、搜索和恢复。

## 功能

- **会话**：按 agent、时间、项目三种方式浏览会话；查看完整对话（文本、思考、工具调用与结果、用量）；正文全文搜索，从搜索结果打开会话时直接定位到命中的那条消息。
- **自动刷新**：设置里可开关，间隔 10 秒 / 30 秒 / 1 分钟 / 5 分钟；会话列表、正在阅读的会话和用量页按间隔刷新（后端按文件修改时间缓存，没变的文件不重新解析）。
- **恢复**：一键在内置终端或外部终端恢复会话，或复制恢复命令。启动前检查 agent 的命令行程序是否存在（找不到时提示并复制命令），以及项目目录是否还在（不在时让用户选择重建目录或在主目录启动）。
- **用量**：参考 cc-switch 的用量面板，按今天 / 7 天 / 30 天 / 全部和 agent 筛选，显示费用、请求数、Token、缓存命中率；短范围是趋势柱状图，「全部」是每日热力图（最近 53 周，可展开更早），以及按 agent / 模型 / 会话的明细；点会话可直接打开。
- **模型价格**：设置 →「用量」或用量页的「价格」按钮。列出未定价的模型（点一下补价格）、搜索、新增 / 编辑 / 删除自定义价格、改过的内置价格恢复默认、从 models.dev 导入或填入。
- **跨 Agent 接力**：阅读页的「接力」把当前会话整理成交接文档（`~/.agent-sessions/handoff/<agent>-<会话 ID>.md`），在原项目目录启动另一个 agent 并让它先读文档；目标 CLI 不支持启动时带提示词的，提示词复制到剪贴板。
- **项目**：按文件夹聚合，列出每个文件夹被哪些 agent 打开过；支持按最近、会话数、名称、目录层级排序（目录排序时父目录在前，子目录缩进）。
- **Agents**：列出已支持的 agent、安装状态和数据目录，可直接新开会话。
- **内置终端**：基于 xterm.js + portable-pty，多标签。
- **界面**：每个 agent 带 logo；侧栏只显示有会话的 agent，支持拖拽排序（顺序存 localStorage）。

已支持 20 个 agent：Claude Code、Codex、Gemini CLI、OpenCode、OpenClaw、Hermes、Grok Build、Pi、Oh My Pi、MiniMax Code、Copilot CLI、Kimi Code、DeepSeek Harness、Antigravity、WorkBuddy、CodeBuddy、ZCode、Cursor、Qoder、Cline。

## 技术栈

- 后端：Rust、Tauri 2.8、rusqlite、portable-pty
- 前端：React 18、Vite 7、Tailwind 3、TanStack Query、Radix UI、xterm.js、dnd-kit
- 包管理：pnpm


应用自身的数据保存在 `~/.agent-sessions`：设置、正文索引、用量缓存 `usage-cache.json`（结构或解析变了要加 `CACHE_VERSION`）、自定义价格 `model-pricing.json`、接力文档 `handoff/`。

## 常用命令

```bash
pnpm install
pnpm dev                                # 开发运行（前端端口 3117）
pnpm build                              # 打包
pnpm typecheck                          # 前端类型检查
cd src-tauri && cargo test --lib        # 后端测试
```

## 新增一个 agent

先确认它在本机的会话存储格式；能复用现有解析器就复用（例如 Qoder 与 Claude Code 格式相同，直接复用 `claude.rs`）。

后端：

1. `session_manager/providers/<id>.rs`：实现 `scan_sessions`、`load_messages`、`session_roots`，附带用合成样本写的测试。
2. `providers/mod.rs` 注册模块。
3. `session_manager/mod.rs`：加入扫描器数组（注意改数组长度）、`load_messages` 分派、`provider_roots`；会话由原软件用数据库管理的，在 `delete_session` 里直接拒绝删除。
4. `session_manager/content.rs`：项目目录查找处加一行。
5. `commands/app.rs`：在 `AGENTS` 里登记显示名、命令行程序名和数据目录。

前端：

1. `lib/api/index.ts` 的 `AppId`。
2. `components/sessions/utils.ts`：`SESSION_APP_IDS`、`SESSION_SOURCE_PATHS`，不允许删除的加进 `NATIVE_DELETE_HINT_KEYS`（同时补中英文文案）。
3. `components/shell/AppGlyph.tsx`：显示名与图标名。
4. `lib/agents.ts`：新开会话用的命令。
5. `icons/extracted/`：logo（`index.ts` 内联 SVG，用 `currentColor` 以适配深浅色），`metadata.ts` 元数据。

## 约定

- 不依赖 cc-switch：会话解析代码最初来自 cc-switch（MIT），但运行时不读取它的任何目录、配置或环境变量。内置价格表 `session_manager/pricing_data.rs` 由 cc-switch 的 `seed_model_pricing` 生成（美元 / 百万 Token），更新时重新生成，不要手改单条；用户价格走 `pricing.rs`，保存后重建匹配目录并清掉用量缓存。models.dev 用系统 `curl` 拉取（不引入 HTTP 客户端）。
- Token 口径：Codex、Gemini 的 `input_tokens` 含缓存命中，统计时减掉；其他 agent 的输入与缓存分开记。
- 接力时启动时带提示词的写法登记在 `lib/agents.ts` 的 `AGENT_PROMPT_ARG`，同样要按 CLI 的 `--help` 确认；命令写进 shell，参数一律用 `shellQuote`。
- 测试隔离用户目录用环境变量 `AGENT_SESSIONS_TEST_HOME`。
- localStorage 键统一以 `agent-sessions.` 开头。
- 恢复命令必须是该 agent 官方 CLI 的真实写法，拿不准就查文档或源码确认。
- 应用图标按 macOS 规格：1024 画布、824 底板居中、圆角半径 185.4；小尺寸单独渲染，直接跑 `pnpm tauri icon` 会覆盖成普通缩放版本。
- 默认窗口 1010×650；应用会记住上次的窗口大小（`tauri-plugin-window-state`）。
- 与用户交流用简体中文。
