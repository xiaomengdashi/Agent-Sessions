# Agent Sessions

Tauri 2 桌面应用：汇总本机 AI 编程 Agent 的会话。功能介绍见 `README.md`。

## 命令

```bash
pnpm dev                            # 开发运行（前端端口 3117）
pnpm build                          # 打包
pnpm typecheck                      # 前端类型检查
cd src-tauri && cargo test --lib    # 后端测试
```

改完至少跑类型检查和后端测试。

## 目录

- `src-tauri/src/session_manager/providers/`：各 Agent 的会话扫描与解析
- `src-tauri/src/session_manager/usage.rs`：用量统计；`pricing.rs`：价格匹配与自定义价格；`pricing_data.rs`：内置价格表（生成文件）
- `src-tauri/src/commands/`：Tauri 命令
- `src/components/`：页面组件（sessions、projects、agents、usage、settings、terminal）
- `src/lib/agents.ts`：各 Agent 新开会话、接力时带提示词的命令写法

## 新增一个 Agent

先确认它在本机的会话存储格式；能复用现有解析器就复用（例如 Qoder 直接复用 `claude.rs`）。

后端：

1. `session_manager/providers/<id>.rs`：实现 `scan_sessions`、`load_messages`、`session_roots`，测试用合成样本。
2. `providers/mod.rs` 注册模块。
3. `session_manager/mod.rs`：加入扫描器数组（注意改数组长度）、`load_messages` 分派、`provider_roots`；会话由原软件用数据库管理的，在 `delete_session` 里拒绝删除。
4. `session_manager/content.rs`：项目目录查找处加一行。
5. `commands/app.rs`：在 `AGENTS` 里登记显示名、命令行程序名和数据目录。

前端：

1. `lib/api/index.ts` 的 `AppId`。
2. `components/sessions/utils.ts`：`SESSION_APP_IDS`、`SESSION_SOURCE_PATHS`；不允许删除的加进 `NATIVE_DELETE_HINT_KEYS`（补中英文文案）。
3. `components/shell/AppGlyph.tsx`：显示名与图标名。
4. `lib/agents.ts`：新开会话的命令；CLI 支持启动时带提示词的，登记到 `AGENT_PROMPT_ARG`。
5. `icons/extracted/`：logo（`index.ts` 内联 SVG，用 `currentColor` 适配深浅色）和 `metadata.ts`。

## 约定

- 运行时不依赖 cc-switch，不读取它的任何目录、配置或环境变量。
- CLI 命令（恢复、新开、接力带提示词）必须是官方真实写法，拿不准就查 `--help`、文档或源码。拼进 shell 的参数一律用 `shellQuote`。
- `pricing_data.rs` 由 cc-switch 的 `seed_model_pricing` 生成，更新时整体重新生成，不要手改单条。models.dev 用系统 `curl` 拉取，不引入 HTTP 客户端。
- Token 口径：Codex、Gemini、Grok Build 的 `input_tokens` 含缓存命中，统计时减掉；其他 Agent 的输入与缓存分开记。
- 用量来源：多数 Agent 取消息 meta；Grok Build 读 `updates.jsonl` / `usage.json`，MiniMax Code 读 `local_runtime_token_usage`（见 `usage.rs::load_usage_messages`）。Cursor 本地不存 token，无法统计。
- 用量解析口径或缓存结构变了，要加 `usage.rs` 的 `CACHE_VERSION`。
- 测试隔离用户目录用环境变量 `AGENT_SESSIONS_TEST_HOME`。
- localStorage 键以 `agent-sessions.` 开头。
- macOS 开发时 Cargo 通过 `src-tauri/scripts/macos-dev-runner.sh` 把二进制包成 `.app` 运行，Dock 才会显示应用名和图标。
- 应用图标按 macOS 规格：1024 画布、824 底板居中、圆角半径 185.4；小尺寸单独渲染，`pnpm tauri icon` 会把它们覆盖成普通缩放版本。
- 与用户交流用简体中文。
