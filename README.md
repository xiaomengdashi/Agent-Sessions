# Agent Sessions

把本机所有 AI 编程 Agent 的会话集中到一个桌面应用里：浏览、搜索、恢复，看用量和费用，还能把一个会话交给另一个 Agent 接着做。

基于 Tauri 2（Rust + React），支持 macOS、Windows、Linux。数据只在本机读取，不会上传。

**会话**

<img src="docs/sessions.png" alt="会话页" width="1280">

**项目**

<img src="docs/projects.png" alt="项目页" width="1280">

**Agents**

<img src="docs/agents.png" alt="Agents 页" width="1280">

**终端**

<img src="docs/terminal.png" alt="终端页" width="1280">

## 功能

- **会话**：按 Agent、时间、项目浏览；查看完整对话，包括思考、工具调用与结果、每条回复的用量。支持标题和正文搜索，从搜索结果打开会话会直接定位到命中的消息。
- **恢复**：一键在内置终端或外部终端恢复会话。启动前会检查 Agent 的命令行程序和项目目录是否还在，目录不在时可以重建或在主目录启动。
- **跨 Agent 接力**：把当前会话整理成交接文档，在原项目目录启动另一个 Agent，让它读完文档后接着做。
- **用量**：按时间范围和 Agent 统计费用、请求数、Token、缓存命中率；短范围显示趋势图，「全部」显示每日热力图；可按 Agent、模型、会话查看明细。
- **模型价格**：会话没记录费用时按模型价格估算。内置 240 多个模型的价格，可以新增、修改，或从 [models.dev](https://models.dev) 导入；没有价格的模型会单独列出来，点一下就能补。
- **项目**：按文件夹聚合，看每个项目被哪些 Agent 打开过。
- **Agents**：查看各 Agent 的安装状态和数据目录，直接新开会话。
- **内置终端**：多标签终端。
- **自动刷新**：会话列表、正在阅读的会话和用量按设定的间隔刷新（10 秒到 5 分钟，可关闭）。
- 浅色 / 深色主题，简体中文 / English。

## 支持的 Agent

Claude Code、Codex、Gemini CLI、OpenCode、OpenClaw、Hermes、Grok Build、Pi、Oh My Pi、MiniMax Code、Copilot CLI、Kimi Code、DeepSeek Harness、Antigravity、WorkBuddy、CodeBuddy、ZCode、Cursor、Qoder、Cline。

应用会自动在各 Agent 的默认数据目录里查找会话，不需要配置。

用量统计依赖 Agent 在本地记录的 token。Cursor 本地不存 token 用量，所以不在用量页里；Grok Build 老版本的会话没有用量记录，也统计不到。

## 从源码构建

需要 [Node.js](https://nodejs.org) 20+、[pnpm](https://pnpm.io)、[Rust](https://rustup.rs) 稳定版，以及 [Tauri 的系统依赖](https://tauri.app/start/prerequisites/)。

```bash
pnpm install
pnpm dev      # 开发运行
pnpm build    # 打包，产物在 src-tauri/target/release/bundle/（macOS 为 .dmg）
```

## 数据存放

应用自己的数据都在 `~/.agent-sessions/`：

| 文件 | 内容 |
| --- | --- |
| `settings.json` | 设置 |
| `model-pricing.json` | 自定义模型价格 |
| `session-index.db` | 正文搜索索引（开启「搜索消息正文」后才有） |
| `usage-cache.json` | 用量统计缓存 |
| `handoff/` | 跨 Agent 接力生成的交接文档 |

除了正文索引和缓存，应用不会改动各 Agent 的数据；只有在你删除会话时，才会删除对应的会话文件。

## 致谢

- 会话解析代码和内置模型价格最初来自 [cc-switch](https://github.com/farion1231/cc-switch)（MIT）。
- 模型价格导入使用 [models.dev](https://models.dev) 的公开数据。
