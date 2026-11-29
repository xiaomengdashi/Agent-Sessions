import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, FolderSearch, History, Play, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { Button } from "@/components/ui/button";
import { HoverTip } from "@/components/ui/hover-tip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  formatRelativeTime,
  getSessionTime,
  shortenHomePath,
} from "@/components/sessions/utils";
import { appApi, type AgentInfo, type AppId } from "@/lib/api";
import { AGENT_START_COMMAND } from "@/lib/agents";
import { useAgentsQuery, useSessionsQuery } from "@/lib/query";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { extractErrorMessage } from "@/utils/errorUtils";

type Filter = "used" | "installed" | "all";

interface AgentStats {
  sessions: number;
  projects: number;
  latest: number;
}

interface AgentsPageProps {
  onShowSessions: (agent: AppId) => void;
  onStartAgent: (agent: AppId) => void;
}

export function AgentsPage({ onShowSessions, onStartAgent }: AgentsPageProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data: agents, isFetching } = useAgentsQuery();
  const { data: sessions } = useSessionsQuery();
  const [filter, setFilter] = useState<Filter>("used");

  const stats = useMemo(() => {
    const map = new Map<string, AgentStats & { dirs: Set<string> }>();
    (sessions ?? []).forEach((session) => {
      const entry = map.get(session.providerId) ?? {
        sessions: 0,
        projects: 0,
        latest: 0,
        dirs: new Set<string>(),
      };
      entry.sessions += 1;
      entry.latest = Math.max(entry.latest, getSessionTime(session));
      if (session.projectDir) entry.dirs.add(session.projectDir);
      entry.projects = entry.dirs.size;
      map.set(session.providerId, entry);
    });
    return map;
  }, [sessions]);

  const list = useMemo(() => {
    const all = [...(agents ?? [])].sort((a, b) => {
      const sa = stats.get(a.id)?.latest ?? 0;
      const sb = stats.get(b.id)?.latest ?? 0;
      if (sa !== sb) return sb - sa;
      return Number(Boolean(b.binaryPath)) - Number(Boolean(a.binaryPath));
    });
    if (filter === "installed") return all.filter((agent) => agent.binaryPath);
    if (filter === "used")
      return all.filter(
        (agent) => agent.binaryPath || (stats.get(agent.id)?.sessions ?? 0) > 0,
      );
    return all;
  }, [agents, stats, filter]);

  const installedCount = (agents ?? []).filter((a) => a.binaryPath).length;

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["agents"] });
    await queryClient.invalidateQueries({ queryKey: ["sessions"] });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppPageHeader
        icon={<Bot className="h-5 w-5" strokeWidth={1.5} />}
        title="Agents"
        titleExtra={
          <span className="text-caption tabular-nums text-fg-3">
            {t("app.installedCount", {
              defaultValue: "已安装 {{count}}",
              count: installedCount,
            })}
          </span>
        }
        actions={
          <HoverTip content={t("common.refresh", { defaultValue: "刷新" })}>
            <Button
              variant="quiet"
              size="icon-compact"
              className="h-8 w-8"
              aria-label={t("common.refresh", { defaultValue: "刷新" })}
              onClick={() => void refresh()}
            >
              <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} />
            </Button>
          </HoverTip>
        }
      />
      <div className="flex shrink-0 items-center px-6 pt-3.5">
        <SegmentedControl<Filter>
          aria-label={t("app.filter", { defaultValue: "筛选" })}
          value={filter}
          onValueChange={setFilter}
          className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
          items={[
            { value: "used", label: t("app.agentsUsed", { defaultValue: "已安装或用过" }) },
            { value: "installed", label: t("app.agentsInstalled", { defaultValue: "已安装" }) },
            { value: "all", label: t("app.agentsAll", { defaultValue: "全部支持的" }) },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
          {list.map((agent) => (
            <AgentCard
              key={agent.id}
              agent={agent}
              stats={stats.get(agent.id)}
              onShowSessions={() => onShowSessions(agent.id)}
              onStart={() => onStartAgent(agent.id)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function AgentCard({
  agent,
  stats,
  onShowSessions,
  onStart,
}: {
  agent: AgentInfo;
  stats?: AgentStats;
  onShowSessions: () => void;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const installed = Boolean(agent.binaryPath);
  const canStart = installed && Boolean(AGENT_START_COMMAND[agent.id]);

  const reveal = async () => {
    try {
      await appApi.revealPath(agent.dataDir);
    } catch (error) {
      toast.error(extractErrorMessage(error));
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-panel border border-border bg-surface p-4">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-border bg-app">
          <AppGlyph app={agent.id} size={26} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-section text-fg-1">
            {APP_DISPLAY_NAME[agent.id] ?? agent.name}
          </span>
          <span
            className={cn(
              "flex items-center gap-1.5 text-caption",
              installed ? "text-success-text" : "text-fg-3",
            )}
          >
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                installed ? "bg-success" : "bg-fg-3",
              )}
            />
            {installed
              ? t("app.installed", { defaultValue: "已安装" })
              : agent.dataDirExists
                ? t("app.notInstalledHasData", { defaultValue: "未找到 CLI，有历史数据" })
                : t("app.notInstalled", { defaultValue: "未安装" })}
          </span>
        </div>
      </div>

      <dl className="m-0 grid grid-cols-3 gap-2">
        <Stat label={t("app.statSessions", { defaultValue: "会话" })} value={stats?.sessions ?? 0} />
        <Stat label={t("app.statProjects", { defaultValue: "项目" })} value={stats?.projects ?? 0} />
        <Stat
          label={t("app.statLatest", { defaultValue: "最近" })}
          value={stats?.latest ? formatRelativeTime(stats.latest, t) : "—"}
        />
      </dl>

      <div className="flex flex-col gap-1 text-caption">
        {agent.binaryPath && (
          <PathLine label="CLI" value={agent.binaryPath} />
        )}
        <PathLine
          label={t("app.dataDir", { defaultValue: "数据" })}
          value={agent.dataDir}
          muted={!agent.dataDirExists}
        />
      </div>

      <div className="mt-auto flex items-center gap-2">
        <Button
          variant="neutral"
          size="compact"
          disabled={!stats?.sessions}
          onClick={onShowSessions}
        >
          <History className="h-3.5 w-3.5" />
          {t("app.viewSessions", { defaultValue: "查看会话" })}
        </Button>
        {canStart && (
          <Button variant="neutral" size="compact" onClick={onStart}>
            <Play className="h-3.5 w-3.5" />
            {t("app.newSession", { defaultValue: "新会话" })}
          </Button>
        )}
        <div className="flex-1" />
        {agent.dataDirExists && (
          <HoverTip content={t("app.revealInFiles", { defaultValue: "在文件管理器中显示" })}>
            <Button
              variant="quiet"
              size="icon-compact"
              aria-label={t("app.revealInFiles", { defaultValue: "在文件管理器中显示" })}
              onClick={() => void reveal()}
            >
              <FolderSearch className="h-4 w-4" />
            </Button>
          </HoverTip>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col rounded-control bg-subtle px-2.5 py-1.5">
      <dt className="text-caption text-fg-3">{label}</dt>
      <dd className="m-0 truncate text-strong tabular-nums text-fg-1">{value}</dd>
    </div>
  );
}

function PathLine({
  label,
  value,
  muted,
}: {
  label: string;
  value: string;
  muted?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2" title={value}>
      <span className="w-8 shrink-0 text-fg-3">{label}</span>
      <code
        className={cn(
          "min-w-0 truncate font-mono text-[11.5px]",
          muted ? "text-fg-3 line-through decoration-fg-3/40" : "text-fg-2",
        )}
      >
        {shortenHomePath(value)}
      </code>
    </div>
  );
}
