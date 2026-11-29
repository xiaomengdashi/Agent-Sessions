import { useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { ptyApi } from "@/lib/api";
import { useTheme } from "@/components/theme-provider";
import { extractErrorMessage } from "@/utils/errorUtils";

const DARK_THEME: ITheme = {
  background: "#1c1c1e",
  foreground: "#e5e5e7",
  cursor: "#e5e5e7",
  selectionBackground: "#3a3a3c",
  black: "#1c1c1e",
  brightBlack: "#636366",
};

const LIGHT_THEME: ITheme = {
  background: "#ffffff",
  foreground: "#1d1d1f",
  cursor: "#1d1d1f",
  selectionBackground: "#d2e3fc",
  black: "#1d1d1f",
  brightBlack: "#8e8e93",
  white: "#d1d1d6",
  brightWhite: "#f2f2f7",
};

interface TerminalViewProps {
  cwd?: string | null;
  command?: string | null;
  active: boolean;
  onExit: () => void;
  onTitle?: (title: string) => void;
}

export function TerminalView({
  cwd,
  command,
  active,
  onExit,
  onTitle,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const ptyIdRef = useRef<number | null>(null);
  const { resolved } = useTheme();
  const onExitRef = useRef(onExit);
  const onTitleRef = useRef(onTitle);
  onExitRef.current = onExit;
  onTitleRef.current = onTitle;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      fontFamily:
        '"JetBrains Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      macOptionIsMeta: true,
      theme: document.documentElement.classList.contains("dark")
        ? DARK_THEME
        : LIGHT_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((_event, uri) => {
        void openUrl(uri);
      }),
    );
    term.open(container);
    termRef.current = term;
    fitRef.current = fit;
    try {
      fit.fit();
    } catch {
      // 容器还没有尺寸时 fit 会抛错，下面的 ResizeObserver 会再来
    }

    let disposed = false;
    const titleSub = term.onTitleChange((title) => onTitleRef.current?.(title));

    void ptyApi
      .spawn({
        cwd,
        command,
        cols: term.cols,
        rows: term.rows,
        onData: (bytes) => {
          if (!disposed) term.write(bytes);
        },
      })
      .then((id) => {
        if (disposed) {
          void ptyApi.kill(id);
          return;
        }
        ptyIdRef.current = id;
      })
      .catch((error) => {
        term.write(
          `\r\n\x1b[31m无法启动终端：${extractErrorMessage(error)}\x1b[0m\r\n`,
        );
      });

    const dataSub = term.onData((data) => {
      const id = ptyIdRef.current;
      if (id !== null) void ptyApi.write(id, data);
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      const id = ptyIdRef.current;
      if (id !== null) void ptyApi.resize(id, cols, rows);
    });

    const observer = new ResizeObserver(() => {
      if (container.clientWidth === 0 || container.clientHeight === 0) return;
      try {
        fit.fit();
      } catch {
        // 忽略
      }
    });
    observer.observe(container);

    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<number>("pty-exit", (event) => {
        if (event.payload === ptyIdRef.current) {
          ptyIdRef.current = null;
          onExitRef.current();
        }
      }).then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      }),
    );

    return () => {
      disposed = true;
      observer.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      titleSub.dispose();
      unlisten?.();
      const id = ptyIdRef.current;
      if (id !== null) void ptyApi.kill(id);
      // xterm 在 open() 后会排一个 setTimeout 去读渲染器尺寸，立即 dispose 会让它抛错
      setTimeout(() => term.dispose(), 50);
    };
    // 只在挂载时启动一次；cwd / command 是这个标签页创建时就定下的
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.theme = resolved === "dark" ? DARK_THEME : LIGHT_THEME;
  }, [resolved]);

  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {
        // 忽略
      }
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  return (
    <div
      className="h-full w-full bg-[var(--bg-app)] px-3 py-2"
      style={{ display: active ? "block" : "none" }}
    >
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
