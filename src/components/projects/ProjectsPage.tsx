import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  Copy,
  Folder,
  FolderOpen,
  FolderSearch,
  History,
  Play,
  SquareTerminal,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { HoverTip } from "@/components/ui/hover-tip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  formatRelativeTime,
  formatSessionTitle,
  getSessionKey,
  groupSessionsByProject,
  isSessionAppId,
  shortenHomePath,
  type SessionProjectGroup,
} from "@/components/sessions/utils";
import { sessionMenuItemClass } from "@/components/sessions/SessionItem";
import { appApi, type AgentInfo, type AppId } from "@/lib/api";
import { AGENT_START_COMMAND } from "@/lib/agents";
import {
  useAgentsQuery,
  useHiddenAgents,
  useSessionsQuery,
} from "@/lib/query";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { SessionMeta } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";

type SortMode = "recent" | "sessions" | "name" | "path";

const SORT_STORAGE_KEY = "agent-sessions.projects.sort";
const SORT_MODES: SortMode[] = ["recent", "sessions", "name", "path"];

const pathSegments = (dir: string) => dir.split(/[\\/]+/).filter(Boolean);

/** 逐级比较路径：父目录在子目录前，同一父目录下的兄弟按名称（数字按大小）相邻。 */
const comparePaths = (a: string, b: string) => {
  const left = pathSegments(a);
  const right = pathSegments(b);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = left[i].localeCompare(right[i], undefined, {
      numeric: true,
      sensitivity: "base",
    });
    if (order !== 0) return order;
  }
  return left.length - right.length;
};

const isInside = (child: string, parent: string) => {
  const c = pathSegments(child);
  const p = pathSegments(parent);
  return c.length > p.length && p.every((segment, i) => segment === c[i]);
};

interface ProjectsPageProps {
  onResume: (session: SessionMeta) => void;
  onOpenTerminal: (options: {
    cwd: string;
    command?: string;
    providerId?: AppId;
    title?: string;
  }) => void;
  onShowSessions: (projectDir: string) => void;
  onOpenAgents?: () => void;
}

const agentCounts = (group: SessionProjectGroup) => {
  const map = new Map<string, number>();
  group.sessions.forEach((session) =>
    map.set(session.providerId, (map.get(session.providerId) ?? 0) + 1),
  );
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
};

export function ProjectsPage({
  onResume,
  onOpenTerminal,
  onShowSessions,
  onOpenAgents,
}: ProjectsPageProps) {
  const { t } = useTranslation();
  const { data, isLoading } = useSessionsQuery();
  const { data: agents } = useAgentsQuery();
  const hiddenAgents = useHiddenAgents();
  const [query, setQuery] = useState("");
  const [sort, setSortState] = useState<SortMode>(() => {
    const saved = localStorage.getItem(SORT_STORAGE_KEY) as SortMode | null;
    return saved && SORT_MODES.includes(saved) ? saved : "recent";
  });
  const setSort = (mode: SortMode) => {
    setSortState(mode);
    localStorage.setItem(SORT_STORAGE_KEY, mode);
  };
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const visibleSessions = useMemo(
    () =>
      (data ?? []).filter((session) => !hiddenAgents.has(session.providerId)),
    [data, hiddenAgents],
  );

  const hiddenSessionCount = useMemo(
    () =>
      (data ?? []).filter((session) => hiddenAgents.has(session.providerId))
        .length,
    [data, hiddenAgents],
  );

  useEffect(() => {
    if (agentFilter && hiddenAgents.has(agentFilter)) {
      setAgentFilter(null);
    }
  }, [agentFilter, hiddenAgents]);

  const groups = useMemo(
    () =>
      groupSessionsByProject(
        visibleSessions,
        t("sessionManager.unknownDirectory", { defaultValue: "未知目录" }),
        t("sessionManager.codexChats", { defaultValue: "Codex 聊天" }),
      ),
    [visibleSessions, t],
  );

  const agentsInUse = useMemo(() => {
    const map = new Map<string, number>();
    groups.forEach((group) =>
      new Set(group.sessions.map((s) => s.providerId)).forEach((id) =>
        map.set(id, (map.get(id) ?? 0) + 1),
      ),
    );
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [groups]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = groups.filter((group) => {
      if (
        agentFilter &&
        !group.sessions.some((session) => session.providerId === agentFilter)
      )
        return false;
      if (!needle) return true;
      return (
        group.label.toLowerCase().includes(needle) ||
        (group.projectDir ?? "").toLowerCase().includes(needle)
      );
    });
    const sorted = [...filtered];
    if (sort === "sessions")
      sorted.sort((a, b) => b.sessions.length - a.sessions.length);
    else if (sort === "name")
      sorted.sort((a, b) => a.label.localeCompare(b.label));
    else if (sort === "path")
      sorted.sort((a, b) =>
        a.projectDir && b.projectDir
          ? comparePaths(a.projectDir, b.projectDir)
          : 0,
      );
    sorted.sort((a, b) =>
      a.projectDir === null ? 1 : b.projectDir === null ? -1 : 0,
    );
    if (sort !== "path") return sorted.map((group) => ({ group, depth: 0, parent: null }));

    // 目录排序下，列表里已有的上级项目作为父级，子项目缩进并显示相对路径
    const ancestors: string[] = [];
    return sorted.map((group) => {
      const dir = group.projectDir;
      if (!dir) return { group, depth: 0, parent: null };
      while (ancestors.length && !isInside(dir, ancestors[ancestors.length - 1]))
        ancestors.pop();
      const parent = ancestors[ancestors.length - 1] ?? null;
      const depth = ancestors.length;
      // 家目录下几乎是所有项目，拿它当父级只会让整张列表缩进一层
      if (shortenHomePath(dir) !== "~") ancestors.push(dir);
      return { group, depth, parent };
    });
  }, [groups, query, sort, agentFilter]);

  const installed = useMemo(
    () =>
      (agents ?? []).filter(
        (agent): agent is AgentInfo =>
          !hiddenAgents.has(agent.id) &&
          Boolean(agent.binaryPath) &&
          Boolean(AGENT_START_COMMAND[agent.id]),
      ),
    [agents, hiddenAgents],
  );

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("app.pathCopied", { defaultValue: "已复制路径" }));
    } catch (error) {
      toast.error(extractErrorMessage(error));
    }
  };

  const reveal = async (path: string) => {
    try {
      await appApi.revealPath(path);
    } catch (error) {
      toast.error(extractErrorMessage(error));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppPageHeader
        icon={<Folder className="h-5 w-5" strokeWidth={1.5} />}
        title={t("app.projects", { defaultValue: "项目" })}
        titleExtra={
          <span className="text-caption tabular-nums text-fg-3">
            {groups.length}
          </span>
        }
      />

      <div className="flex shrink-0 items-center gap-2 px-6 pt-3.5">
        <div className="min-w-0 flex-1">
          <SearchField
            value={query}
            onValueChange={setQuery}
            clearLabel={t("sessionManager.clearSearch", { defaultValue: "清空搜索" })}
            placeholder={t("app.searchProjects", {
              defaultValue: "搜索文件夹名或路径",
            })}
            autoComplete="off"
          />
        </div>
        <SegmentedControl<SortMode>
          aria-label={t("app.sortBy", { defaultValue: "排序" })}
          value={sort}
          onValueChange={setSort}
          className="h-8 shrink-0 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
          items={[
            { value: "recent", label: t("app.sortRecent", { defaultValue: "最近" }) },
            { value: "sessions", label: t("app.sortSessions", { defaultValue: "会话数" }) },
            { value: "name", label: t("app.sortName", { defaultValue: "名称" }) },
            { value: "path", label: t("app.sortPath", { defaultValue: "目录" }) },
          ]}
        />
      </div>

      {agentsInUse.length > 1 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-6 pt-2.5">
          <FilterChip
            active={agentFilter === null}
            onClick={() => setAgentFilter(null)}
            label={t("sessionManager.allApps", { defaultValue: "全部应用" })}
          />
          {agentsInUse.map(([id, count]) => (
            <FilterChip
              key={id}
              active={agentFilter === id}
              onClick={() => setAgentFilter(agentFilter === id ? null : id)}
              icon={isSessionAppId(id) ? <AppGlyph app={id} size={14} /> : null}
              label={isSessionAppId(id) ? APP_DISPLAY_NAME[id] : id}
              count={count}
            />
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3">
        {isLoading && (
          <p className="m-0 py-10 text-center text-body text-fg-2">
            {t("app.scanning", { defaultValue: "正在扫描本机会话…" })}
          </p>
        )}
        {!isLoading && visible.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <p className="m-0 text-body text-fg-2">
              {!query.trim() &&
              !agentFilter &&
              groups.length === 0 &&
              hiddenSessionCount > 0
                ? t("app.noVisibleProjects", {
                    defaultValue: "当前显示的 Agent 还没有项目记录",
                  })
                : t("app.noProjects", { defaultValue: "没有匹配的项目" })}
            </p>
            {!query.trim() &&
              !agentFilter &&
              groups.length === 0 &&
              hiddenSessionCount > 0 && (
                <>
                  <p className="m-0 text-caption text-fg-3">
                    {t("sessionManager.hiddenSessionsHint", {
                      defaultValue:
                        "另有 {{count}} 个会话来自已隐藏的 Agent，可在 Agents 页重新开启显示。",
                      count: hiddenSessionCount,
                    })}
                  </p>
                  {onOpenAgents && (
                    <Button
                      variant="neutral"
                      size="compact"
                      className="mt-1"
                      onClick={onOpenAgents}
                    >
                      {t("app.manageAgents", { defaultValue: "管理 Agents" })}
                    </Button>
                  )}
                </>
              )}
          </div>
        )}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {visible.map(({ group, depth, parent }) => {
            const open = expanded.has(group.key);
            const counts = agentCounts(group);
            const dir = group.projectDir;
            const relative =
              dir && parent ? pathSegments(dir).slice(pathSegments(parent).length).join("/") : null;
            return (
              <li
                key={group.key}
                style={depth ? { marginInlineStart: Math.min(depth, 4) * 24 } : undefined}
                className="overflow-hidden rounded-panel border border-border bg-surface"
              >
                <div className="flex items-center gap-3 px-3 py-2.5">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => toggle(group.key)}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-control text-left"
                  >
                    <ChevronDown
                      className={cn(
                        "h-4 w-4 shrink-0 text-fg-2 transition-transform",
                        !open && "-rotate-90",
                      )}
                    />
                    {open ? (
                      <FolderOpen className="h-5 w-5 shrink-0 text-fg-2" strokeWidth={1.5} />
                    ) : (
                      <Folder className="h-5 w-5 shrink-0 text-fg-2" strokeWidth={1.5} />
                    )}
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-strong text-fg-1">
                        {group.label}
                      </span>
                      <span className="truncate text-caption text-fg-3" title={dir ?? undefined}>
                        {relative
                          ? `${shortenHomePath(parent!)} / ${relative}`
                          : dir
                            ? shortenHomePath(dir)
                            : "—"}
                      </span>
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    {counts.map(([id, count]) => (
                      <HoverTip
                        key={id}
                        content={`${isSessionAppId(id) ? APP_DISPLAY_NAME[id] : id} · ${t("app.sessionCount", { defaultValue: "{{count}} 个会话", count })}`}
                      >
                        <span className="flex h-7 items-center gap-1 rounded-full border border-border bg-app pe-2 ps-1.5 text-caption tabular-nums text-fg-2">
                          {isSessionAppId(id) && <AppGlyph app={id} size={14} />}
                          {count}
                        </span>
                      </HoverTip>
                    ))}
                  </div>

                  <span className="w-[72px] shrink-0 text-right text-caption tabular-nums text-fg-3">
                    {formatRelativeTime(group.latest, t)}
                  </span>

                  {dir && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <HoverTip content={t("app.openTerminalHere", { defaultValue: "在这里打开终端" })}>
                        <Button
                          variant="quiet"
                          size="icon-compact"
                          aria-label={t("app.openTerminalHere", { defaultValue: "在这里打开终端" })}
                          onClick={() =>
                            onOpenTerminal({ cwd: dir, title: group.label })
                          }
                        >
                          <SquareTerminal className="h-4 w-4" />
                        </Button>
                      </HoverTip>
                      <DropdownMenu>
                        <HoverTip content={t("app.startAgent", { defaultValue: "在这里启动 Agent" })}>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="quiet"
                              size="icon-compact"
                              aria-label={t("app.startAgent", { defaultValue: "在这里启动 Agent" })}
                            >
                              <Play className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                        </HoverTip>
                        <DropdownMenuContent align="end" className="w-[220px] rounded-panel p-1 shadow-v7-md">
                          <DropdownMenuLabel className="px-2 py-1 text-caption font-normal text-fg-3">
                            {t("app.newSessionIn", {
                              defaultValue: "在 {{name}} 里新开会话",
                              name: group.label,
                            })}
                          </DropdownMenuLabel>
                          {installed.length === 0 && (
                            <DropdownMenuItem disabled className={sessionMenuItemClass}>
                              {t("app.noInstalledAgents", { defaultValue: "没有检测到已安装的 Agent" })}
                            </DropdownMenuItem>
                          )}
                          {installed.map((agent) => (
                            <DropdownMenuItem
                              key={agent.id}
                              className={sessionMenuItemClass}
                              onSelect={() =>
                                onOpenTerminal({
                                  cwd: dir,
                                  command: AGENT_START_COMMAND[agent.id],
                                  providerId: agent.id,
                                  title: `${APP_DISPLAY_NAME[agent.id]} · ${group.label}`,
                                })
                              }
                            >
                              <AppGlyph app={agent.id} size={16} />
                              <span className="truncate">{APP_DISPLAY_NAME[agent.id]}</span>
                            </DropdownMenuItem>
                          ))}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem className={sessionMenuItemClass} onSelect={() => onShowSessions(dir)}>
                            <History className="h-4 w-4 text-fg-2" />
                            {t("app.showSessions", { defaultValue: "在会话列表中查看" })}
                          </DropdownMenuItem>
                          <DropdownMenuItem className={sessionMenuItemClass} onSelect={() => void reveal(dir)}>
                            <FolderSearch className="h-4 w-4 text-fg-2" />
                            {t("app.revealInFiles", { defaultValue: "在文件管理器中显示" })}
                          </DropdownMenuItem>
                          <DropdownMenuItem className={sessionMenuItemClass} onSelect={() => void copy(dir)}>
                            <Copy className="h-4 w-4 text-fg-2" />
                            {t("app.copyPath", { defaultValue: "复制路径" })}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}
                </div>

                {open && (
                  <ul className="m-0 list-none border-t border-border p-0">
                    {group.sessions.map((session) => (
                      <ProjectSessionRow
                        key={getSessionKey(session)}
                        session={session}
                        onResume={() => onResume(session)}
                      />
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  icon,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  icon?: React.ReactNode;
  label: string;
  count?: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-caption transition-colors",
        active
          ? "border-transparent bg-inverse text-inverse-fg"
          : "border-border bg-surface text-fg-2 hover:bg-subtle hover:text-fg-1",
      )}
    >
      {icon}
      <span>{label}</span>
      {count !== undefined && <span className="tabular-nums opacity-70">{count}</span>}
    </button>
  );
}

function ProjectSessionRow({
  session,
  onResume,
}: {
  session: SessionMeta;
  onResume: () => void;
}) {
  const { t } = useTranslation();
  return (
    <li className="group flex items-center gap-3 border-b border-border px-3 py-2 last:border-b-0 hover:bg-subtle">
      <span className="w-4" />
      {isSessionAppId(session.providerId) && (
        <AppGlyph app={session.providerId} size={16} />
      )}
      <span className="min-w-0 flex-1 truncate text-body text-fg-1">
        {formatSessionTitle(session)}
      </span>
      <span className="shrink-0 text-caption tabular-nums text-fg-3">
        {formatRelativeTime(session.lastActiveAt ?? session.createdAt, t)}
      </span>
      <Button
        variant="neutral"
        size="compact"
        disabled={!session.resumeCommand}
        onClick={onResume}
        className="shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      >
        <Play className="h-3.5 w-3.5" />
        {t("sessionManager.resume", { defaultValue: "恢复" })}
      </Button>
    </li>
  );
}
