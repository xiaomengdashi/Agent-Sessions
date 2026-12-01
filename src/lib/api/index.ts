import { Channel, invoke } from "@tauri-apps/api/core";

export { sessionsApi } from "./sessions";
export type { DeleteSessionOptions, DeleteSessionResult } from "./sessions";

export type AppId =
  | "claude"
  | "claude-desktop"
  | "codex"
  | "gemini"
  | "grokbuild"
  | "opencode"
  | "openclaw"
  | "hermes"
  | "pi"
  | "mcode"
  | "kimi"
  | "dsh"
  | "agy"
  | "omp"
  | "copilot"
  | "workbuddy"
  | "codebuddy"
  | "zcode"
  | "cursor"
  | "qoder"
  | "cline";

export interface AgentInfo {
  id: AppId;
  name: string;
  binaryPath?: string;
  dataDir: string;
  dataDirExists: boolean;
}

export interface AppSettings {
  preferredTerminal?: string | null;
  customTerminalCommand?: string | null;
  sessionContentSearchEnabled: boolean;
  resumeTarget?: "builtin" | "external" | null;
  theme?: "light" | "dark" | "system" | null;
  /** 缺省（null）视为开启 */
  autoRefreshEnabled?: boolean | null;
  autoRefreshIntervalSecs?: number | null;
  /** 设为不显示的 Agent ID 列表（用量统计不受影响） */
  hiddenAgents?: string[];
}

export const appApi = {
  listAgents: () => invoke<AgentInfo[]>("list_agents"),
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<AppSettings>("save_settings", { settings }),
  getPlatform: () => invoke<string>("get_platform"),
  pathExists: (path: string) => invoke<boolean>("path_exists", { path }),
  createDirectory: (path: string) => invoke<void>("create_directory", { path }),
  revealPath: (path: string) =>
    invoke<boolean>("reveal_session_path", { path }),
};

export const ptyApi = {
  async spawn(options: {
    cwd?: string | null;
    command?: string | null;
    cols: number;
    rows: number;
    onData: (data: Uint8Array) => void;
  }): Promise<number> {
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (buffer) => options.onData(new Uint8Array(buffer));
    return await invoke<number>("pty_spawn", {
      cwd: options.cwd ?? null,
      command: options.command ?? null,
      cols: options.cols,
      rows: options.rows,
      onData: channel,
    });
  },
  write: (id: number, data: Uint8Array) =>
    invoke<void>("pty_write", { id, data: Array.from(data) }),
  resize: (id: number, cols: number, rows: number) =>
    invoke<void>("pty_resize", { id, cols, rows }),
  kill: (id: number) => invoke<void>("pty_kill", { id }),
};
