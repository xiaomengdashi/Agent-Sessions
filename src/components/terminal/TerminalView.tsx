import { useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { ptyApi } from "@/lib/api";
import { useTheme } from "@/components/theme-provider";
import { extractErrorMessage } from "@/utils/errorUtils";

/**
 * 回答 TUI 的颜色查询（OSC 10 前景、OSC 11 背景、OSC 4 调色板）。
 * xterm.js 不回答这些查询，而 pi 这类 TUI 要先问到终端的背景色才肯画彩色界面，
 * 问不到就退回没有高亮的简版；iTerm 会回答，所以在 iTerm 里是正常的。
 */
/**
 * xterm.js 收到颜色查询后不回写给程序，而且它的内置解析只认每条 OSC 的前两项，
 * `OSC 10;?;11;?` 这种组合查询会被拆错。这里按整条原文解析并应答。
 */
interface TerminalCore {
  _core: {
    _themeService: {
      _colors: {
        foreground: { css: string };
        background: { css: string };
        cursor: { css: string };
        ansi: { css: string }[];
      };
    };
  };
  parser: {
    registerOscHandler(
      ident: number,
      callback: (data: string) => boolean,
    ): void;
  };
  input(data: string, wasUserInput?: boolean): void;
}

const SPECIAL_COLORS = [10, 11, 12];

function installColorReports(term: Terminal) {
  const core = term as unknown as TerminalCore;
  const rgb = (css: string) =>
    css
      .slice(1, 7)
      .replace(/../g, (byte) => `${byte}${byte}`)
      .match(/..../g)
      ?.join("/");
  const colorOf = (osc: number, index?: number) => {
    const colors = core._core._themeService._colors;
    if (osc === 10) return colors.foreground.css;
    if (osc === 11) return colors.background.css;
    if (osc === 12) return colors.cursor.css;
    return index === undefined ? undefined : colors.ansi[index]?.css;
  };
  const handle = (first: number) => (data: string) => {
    const items = data.split(";");
    const parts: string[] = [];
    let osc = first;
    let index: number | undefined;
    const take = (value: string) => {
      if (value !== "?") return;
      const css = colorOf(osc, index);
      if (css) {
        parts.push(
          `${osc};${index === undefined ? "" : `${index};`}rgb:${rgb(css)}`,
        );
      }
    };
    for (const item of items) {
      if (/^\d+$/.test(item) && SPECIAL_COLORS.includes(Number(item))) {
        osc = Number(item);
        index = undefined;
      } else if (osc === 4 && index === undefined && /^\d+$/.test(item)) {
        index = Number(item);
      } else {
        take(item);
        if (osc === 4) index = undefined;
      }
    }
    if (!parts.length) return false;
    core.input(`\x1b]${parts.join(";")}\x1b\\`, false);
    return true;
  };
  for (const osc of [4, ...SPECIAL_COLORS]) {
    core.parser.registerOscHandler(osc, handle(osc));
  }
}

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
    installColorReports(term);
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
      if (id !== null) void ptyApi.write(id, new TextEncoder().encode(data));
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
