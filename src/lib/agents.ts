import type { AppId } from "@/lib/api";

/**
 * 启动时直接发出第一条消息的写法：值是放在消息前面的参数（空串＝消息直接作为位置参数）。
 * 只列核对过 `--help` 或官方文档的；不在表里的 Agent 接力时先启动、再让用户粘贴。
 */
export const AGENT_PROMPT_ARG: Partial<Record<AppId, string>> = {
  claude: "",
  codex: "",
  cursor: "",
  grokbuild: "",
  pi: "",
  opencode: "--prompt",
  gemini: "-i",
  agy: "-i",
};

/** POSIX shell 单引号转义 */
export const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** 在某个目录里新开一个会话用的命令；没有 CLI 入口（桌面端 / 网关托管）的不列 */
export const AGENT_START_COMMAND: Partial<Record<AppId, string>> = {
  claude: "claude",
  codex: "codex",
  gemini: "gemini",
  opencode: "opencode",
  agy: "agy",
  copilot: "copilot",
  grokbuild: "grok",
  pi: "pi",
  omp: "omp",
  kimi: "kimi",
  dsh: "dsh",
  mcode: "mcode",
  codebuddy: "codebuddy",
  hermes: "hermes",
  cursor: "cursor-agent",
  qoder: "qodercli",
  cline: "cline",
};
