import type { AppId } from "@/lib/api";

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
