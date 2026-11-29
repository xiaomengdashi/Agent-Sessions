import { Plus, SquareTerminal, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AppGlyph } from "@/components/shell/AppGlyph";
import { isSessionAppId, shortenHomePath } from "@/components/sessions/utils";
import { HoverTip } from "@/components/ui/hover-tip";
import { DRAG_REGION_ATTR } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { TerminalView } from "./TerminalView";

export interface TerminalTab {
  id: string;
  title: string;
  cwd?: string | null;
  command?: string | null;
  providerId?: string;
  exited?: boolean;
}

interface TerminalWorkspaceProps {
  tabs: TerminalTab[];
  activeId: string | null;
  visible: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onExit: (id: string) => void;
  onRename: (id: string, title: string) => void;
}

export function TerminalWorkspace({
  tabs,
  activeId,
  visible,
  onSelect,
  onClose,
  onNew,
  onExit,
  onRename,
}: TerminalWorkspaceProps) {
  const { t } = useTranslation();

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      style={{ display: visible ? "flex" : "none" }}
    >
      <div
        className="flex h-[52px] shrink-0 items-end gap-1 border-b border-border pe-3 ps-4"
        {...DRAG_REGION_ATTR}
      >
        <div
          role="tablist"
          className="flex min-w-0 flex-1 items-end gap-1 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={active}
                tabIndex={0}
                onClick={() => onSelect(tab.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onSelect(tab.id);
                }}
                title={tab.cwd ? shortenHomePath(tab.cwd) : undefined}
                className={cn(
                  "group mb-[-1px] flex h-9 max-w-[220px] shrink-0 cursor-default items-center gap-2 rounded-t-[8px] border border-b-0 pe-1.5 ps-3 text-body transition-colors",
                  active
                    ? "border-border bg-app text-fg-1"
                    : "border-transparent text-fg-2 hover:bg-subtle hover:text-fg-1",
                )}
              >
                {tab.providerId && isSessionAppId(tab.providerId) ? (
                  <AppGlyph app={tab.providerId} size={14} />
                ) : (
                  <SquareTerminal className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className={cn("truncate", tab.exited && "text-fg-3 line-through")}>
                  {tab.title}
                </span>
                <button
                  type="button"
                  aria-label={t("app.closeTab", { defaultValue: "关闭标签页" })}
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-fg-3 opacity-0 hover:bg-selected hover:text-fg-1 group-hover:opacity-100 aria-selected:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
          <HoverTip content={t("app.newTerminal", { defaultValue: "新建终端" })}>
            <button
              type="button"
              onClick={onNew}
              aria-label={t("app.newTerminal", { defaultValue: "新建终端" })}
              className="mb-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-fg-2 hover:bg-subtle hover:text-fg-1"
            >
              <Plus className="h-4 w-4" />
            </button>
          </HoverTip>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        {tabs.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-fg-2">
            <SquareTerminal className="h-10 w-10 text-fg-3" strokeWidth={1.25} />
            <p className="m-0 text-body">
              {t("app.noTerminal", {
                defaultValue: "还没有打开的终端。在会话列表点「恢复」，或者新建一个。",
              })}
            </p>
            <button
              type="button"
              onClick={onNew}
              className="h-control rounded-control border border-border-strong bg-surface px-3.5 text-body font-medium text-fg-1 hover:bg-subtle"
            >
              {t("app.newTerminal", { defaultValue: "新建终端" })}
            </button>
          </div>
        )}
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className="absolute inset-0"
            style={{ display: tab.id === activeId ? "block" : "none" }}
          >
            <TerminalView
              cwd={tab.cwd}
              command={tab.command}
              active={visible && tab.id === activeId}
              onExit={() => onExit(tab.id)}
              onTitle={(title) => !tab.providerId && onRename(tab.id, title)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
