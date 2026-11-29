import { forwardRef, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from "@dnd-kit/modifiers";
import { CSS } from "@dnd-kit/utilities";
import {
  Bot,
  Folder,
  History,
  LayoutGrid,
  Settings as SettingsIcon,
  SquareTerminal,
} from "lucide-react";
import { AgentsPage } from "@/components/agents/AgentsPage";
import { ProjectsPage } from "@/components/projects/ProjectsPage";
import {
  SessionManagerPage,
  type AppFilter,
} from "@/components/sessions/SessionManagerPage";
import {
  formatSessionTitle,
  groupSessionsByProject,
  isSessionAppId,
  SESSION_APP_IDS,
  type SessionAppId,
} from "@/components/sessions/utils";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import {
  TerminalWorkspace,
  type TerminalTab,
} from "@/components/terminal/TerminalWorkspace";
import { appApi, sessionsApi, type AppId } from "@/lib/api";
import { AGENT_START_COMMAND } from "@/lib/agents";
import { DRAG_REGION_ATTR, isMac } from "@/lib/platform";
import { useSessionsQuery, useSettingsQuery } from "@/lib/query";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { SessionMeta } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";
import { generateUUID } from "@/utils/uuid";

type Page = "sessions" | "projects" | "agents" | "terminal" | "settings";

const AGENT_ORDER_STORAGE_KEY = "agent-sessions.sidebar.agentOrder";

const loadAgentOrder = (): AppId[] => {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(AGENT_ORDER_STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(parsed) ? parsed.filter(isSessionAppId) : [];
  } catch {
    return [];
  }
};

export default function App() {
  const { t } = useTranslation();
  const [page, setPage] = useState<Page>("sessions");
  const [appFilter, setAppFilter] = useState<AppFilter>("all");
  const [sessionQuery, setSessionQuery] = useState<string | undefined>();
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const { data: sessions } = useSessionsQuery();
  const { data: settings } = useSettingsQuery();
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    (sessions ?? []).forEach((s) =>
      map.set(s.providerId, (map.get(s.providerId) ?? 0) + 1),
    );
    return map;
  }, [sessions]);

  const projectCount = useMemo(
    () => groupSessionsByProject(sessions ?? [], "", "").length,
    [sessions],
  );

  const [agentOrder, setAgentOrder] = useState<AppId[]>(loadAgentOrder);

  const sidebarAgents = useMemo(() => {
    const rank = new Map(agentOrder.map((id, index) => [id, index]));
    return SESSION_APP_IDS.filter((id) => (counts.get(id) ?? 0) > 0).sort(
      (a, b) =>
        (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) ||
        (counts.get(b) ?? 0) - (counts.get(a) ?? 0),
    );
  }, [agentOrder, counts]);

  const saveAgentOrder = (order: AppId[]) => {
    setAgentOrder(order);
    if (order.length) {
      localStorage.setItem(AGENT_ORDER_STORAGE_KEY, JSON.stringify(order));
    } else {
      localStorage.removeItem(AGENT_ORDER_STORAGE_KEY);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const onAgentDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = sidebarAgents.indexOf(active.id as SessionAppId);
    const to = sidebarAgents.indexOf(over.id as SessionAppId);
    const moved = arrayMove(sidebarAgents, from, to);
    // 当前没有会话、没显示出来的 agent 保留原先的相对位置，排在后面
    saveAgentOrder([
      ...moved,
      ...agentOrder.filter((id) => !moved.includes(id as SessionAppId)),
    ]);
  };

  const openTerminal = useCallback(
    (options: {
      cwd?: string | null;
      command?: string | null;
      providerId?: AppId | string;
      title?: string;
    }) => {
      const id = generateUUID();
      setTabs((current) => [
        ...current,
        {
          id,
          title:
            options.title ??
            t("app.terminal", { defaultValue: "终端" }) +
              ` ${current.length + 1}`,
          cwd: options.cwd,
          command: options.command,
          providerId: options.providerId,
        },
      ]);
      setActiveTab(id);
      setPage("terminal");
    },
    [t],
  );

  const resume = useCallback(
    async (session: SessionMeta) => {
      const command = session.resumeCommand;
      if (!command) return;
      const agent = await appApi
        .listAgents()
        .then((list) => list.find((a) => a.id === session.providerId))
        .catch(() => undefined);
      if (agent && !agent.binaryPath) {
        await navigator.clipboard.writeText(command).catch(() => undefined);
        toast.error(
          t("app.agentCliMissing", {
            defaultValue:
              "找不到 {{name}} 的命令行程序，可能已被卸载或移动。重新安装后即可恢复，恢复命令已复制。",
            name: agent.name,
          }),
        );
        return;
      }
      if (settings?.resumeTarget === "external") {
        try {
          await sessionsApi.launchTerminal({
            command,
            cwd: session.projectDir ?? undefined,
          });
          toast.success(
            t("app.launchedExternal", { defaultValue: "已在外部终端中恢复" }),
          );
        } catch (error) {
          await navigator.clipboard.writeText(command).catch(() => undefined);
          toast.error(
            t("app.launchExternalFailed", {
              defaultValue: "无法打开外部终端：{{error}}。恢复命令已复制。",
              error: extractErrorMessage(error),
            }),
          );
        }
        return;
      }
      openTerminal({
        cwd: session.projectDir,
        command,
        providerId: session.providerId,
        title: formatSessionTitle(session),
      });
    },
    [openTerminal, settings?.resumeTarget, t],
  );

  const closeTab = (id: string) => {
    setTabs((current) => {
      const index = current.findIndex((tab) => tab.id === id);
      const next = current.filter((tab) => tab.id !== id);
      if (activeTab === id) {
        setActiveTab(next[Math.min(index, next.length - 1)]?.id ?? null);
      }
      return next;
    });
  };

  const showSessions = (filter: AppFilter, query?: string) => {
    setAppFilter(filter);
    setSessionQuery(query);
    setPage("sessions");
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-app text-fg-1">
      <aside className="flex w-[220px] shrink-0 flex-col border-r border-border bg-sidebar">
        <div
          {...DRAG_REGION_ATTR}
          className={cn(
            "flex shrink-0 items-end px-4 pb-2",
            isMac() ? "h-[52px]" : "h-12",
          )}
        >
          {!isMac() && (
            <span className="text-strong text-fg-1">Agent Sessions</span>
          )}
        </div>

        <nav className="flex flex-col gap-0.5 px-2">
          <NavItem
            icon={<History className="h-4 w-4" />}
            label={t("nav.sessions", { defaultValue: "会话" })}
            count={sessions?.length}
            active={page === "sessions" && appFilter === "all"}
            onClick={() => showSessions("all")}
          />
          <NavItem
            icon={<Folder className="h-4 w-4" />}
            label={t("app.projects", { defaultValue: "项目" })}
            count={sessions ? projectCount : undefined}
            active={page === "projects"}
            onClick={() => setPage("projects")}
          />
          <NavItem
            icon={<Bot className="h-4 w-4" />}
            label="Agents"
            active={page === "agents"}
            onClick={() => setPage("agents")}
          />
          <NavItem
            icon={<SquareTerminal className="h-4 w-4" />}
            label={t("app.terminal", { defaultValue: "终端" })}
            count={tabs.length || undefined}
            active={page === "terminal"}
            onClick={() => {
              setPage("terminal");
              if (tabs.length === 0) openTerminal({});
            }}
          />
        </nav>

        <div className="mt-4 flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            <NavItem
              icon={<LayoutGrid className="h-4 w-4" />}
              label={t("sessionManager.allApps", { defaultValue: "全部应用" })}
              count={sessions?.length}
              active={page === "sessions" && appFilter === "all"}
              onClick={() => showSessions("all")}
              compact
            />
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis, restrictToParentElement]}
              onDragEnd={onAgentDragEnd}
            >
              <SortableContext
                items={sidebarAgents}
                strategy={verticalListSortingStrategy}
              >
                <div className="flex flex-col">
                  {sidebarAgents.map((id) => (
                    <SortableAgentItem
                      key={id}
                      id={id}
                      count={counts.get(id)}
                      active={page === "sessions" && appFilter === id}
                      onClick={() => showSessions(id)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        </div>

        <div className="border-t border-border p-2">
          <NavItem
            icon={<SettingsIcon className="h-4 w-4" />}
            label={t("app.settings", { defaultValue: "设置" })}
            active={page === "settings"}
            onClick={() => setPage("settings")}
          />
        </div>
      </aside>

      <main id="content-area" className="flex min-w-0 flex-1 flex-col">
        <div
          className="flex min-h-0 flex-1 flex-col"
          style={{ display: page === "sessions" ? "flex" : "none" }}
        >
          <SessionManagerPage
            appId={appFilter}
            onAppIdChange={setAppFilter}
            initialQuery={sessionQuery}
            onResume={(session) => void resume(session)}
            onOpenTerminalSettings={() => setPage("settings")}
          />
        </div>
        {page === "projects" && (
          <ProjectsPage
            onResume={(session) => void resume(session)}
            onOpenTerminal={openTerminal}
            onShowSessions={(dir) => showSessions("all", dir)}
          />
        )}
        {page === "agents" && (
          <AgentsPage
            onShowSessions={(agent) =>
              showSessions(isSessionAppId(agent) ? agent : "all")
            }
            onStartAgent={(agent) =>
              openTerminal({
                command: AGENT_START_COMMAND[agent],
                providerId: agent,
                title: APP_DISPLAY_NAME[agent],
              })
            }
          />
        )}
        <TerminalWorkspace
          tabs={tabs}
          activeId={activeTab}
          visible={page === "terminal"}
          onSelect={setActiveTab}
          onClose={closeTab}
          onNew={() => openTerminal({})}
          onExit={(id) =>
            setTabs((current) =>
              current.map((tab) =>
                tab.id === id ? { ...tab, exited: true } : tab,
              ),
            )
          }
          onRename={(id, title) =>
            setTabs((current) =>
              current.map((tab) => (tab.id === id ? { ...tab, title } : tab)),
            )
          }
        />
        {page === "settings" && <SettingsPage />}
      </main>
    </div>
  );
}

function SortableAgentItem({
  id,
  count,
  active,
  onClick,
}: {
  id: SessionAppId;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  return (
    <NavItem
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "touch-none",
        isDragging && "relative z-10 cursor-grabbing bg-subtle shadow-sm",
      )}
      icon={<AppGlyph app={id} size={15} badgeClassName="bg-sidebar" />}
      label={APP_DISPLAY_NAME[id]}
      count={count}
      active={active}
      onClick={onClick}
      compact
    />
  );
}

type NavItemProps = {
  icon: React.ReactNode;
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
  compact?: boolean;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick">;

const NavItem = forwardRef<HTMLButtonElement, NavItemProps>(function NavItem(
  { icon, label, count, active, onClick, compact, className, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-control px-2.5 text-left text-body transition-colors",
        compact ? "h-7" : "h-8",
        active
          ? "bg-selected font-medium text-fg-1"
          : "text-fg-2 hover:bg-subtle hover:text-fg-1",
        className,
      )}
    >
      <span className="flex w-4 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined && (
        <span className="shrink-0 text-caption tabular-nums text-fg-3">
          {count}
        </span>
      )}
    </button>
  );
});
