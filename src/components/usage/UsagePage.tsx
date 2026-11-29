import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChartColumn,
  ChevronDown,
  Loader2,
  RefreshCw,
  Tag,
} from "lucide-react";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { AppGlyph, APP_DISPLAY_NAME } from "@/components/shell/AppGlyph";
import { isSessionAppId } from "@/components/sessions/utils";
import { HelpTip } from "@/components/ui/help-tip";
import { HoverTip } from "@/components/ui/hover-tip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useMoneyFormat } from "@/hooks/useMoneyFormat";
import { useUsageStatsQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import type { SessionUsage } from "@/types";
import {
  cacheHitRate,
  dailyUsage,
  metricValue,
  summarizeUsage,
  totalTokens,
  USAGE_METRICS,
  USAGE_RANGES,
  type SeriesPoint,
  type UsageMetric,
  type UsageRange,
  type UsageRow,
} from "./aggregate";
import {
  fmtInt,
  formatHitRatePercent,
  formatTokensCompact,
  getLocaleFromLanguage,
} from "./format";
import { UsageHeatmap } from "./UsageHeatmap";
import { PricingDialog } from "./pricing/PricingDialog";
import { UsageTooltipCard } from "./UsageTooltipCard";

const RANGE_KEY = "agent-sessions.usage.range";
const METRIC_KEY = "agent-sessions.usage.metric";
const TAB_KEY = "agent-sessions.usage.tab";
const TABS = ["agents", "models", "sessions"] as const;
type UsageTab = (typeof TABS)[number];
const SESSION_ROWS = 50;

function useRemembered<T extends string>(
  key: string,
  options: readonly T[],
  fallback: T,
) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window.localStorage.getItem(key) as T | null;
      return saved && options.includes(saved) ? saved : fallback;
    } catch {
      return fallback;
    }
  });
  const update = (next: T) => {
    setValue(next);
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // 存不了就只在本次生效
    }
  };
  return [value, update] as const;
}

/** 每 30 秒重渲染一次，让「N 分钟前更新」跟着走 */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

const agentName = (id: string) =>
  isSessionAppId(id) ? APP_DISPLAY_NAME[id] : id;

interface UsagePageProps {
  onOpenSession: (session: SessionUsage) => void;
}

/** 用量统计：页头 → 范围栏 → 概览（指标条 + 趋势图）→ 明细（按 Agent / 模型 / 会话） */
export function UsagePage({ onOpenSession }: UsagePageProps) {
  const { t, i18n } = useTranslation();
  const locale = getLocaleFromLanguage(i18n.resolvedLanguage || i18n.language);
  const { money, moneyTitle } = useMoneyFormat();
  const query = useUsageStatsQuery();
  const now = useNow();
  const [range, setRange] = useRemembered<UsageRange>(
    RANGE_KEY,
    USAGE_RANGES,
    "7d",
  );
  const [metric, setMetric] = useRemembered<UsageMetric>(
    METRIC_KEY,
    USAGE_METRICS,
    "cost",
  );
  const [tab, setTab] = useRemembered<UsageTab>(TAB_KEY, TABS, "agents");
  const [agent, setAgent] = useState<string | null>(null);
  const [tokensOpen, setTokensOpen] = useState(false);
  const [pricingOpen, setPricingOpen] = useState(false);

  const summary = useMemo(
    () => summarizeUsage(query.data ?? [], { range, agent, now }),
    [query.data, range, agent, now],
  );
  const daily = useMemo(
    () => (range === "all" ? dailyUsage(query.data ?? [], agent) : null),
    [query.data, range, agent],
  );
  const agents = useMemo(() => {
    const list = [...summary.agents];
    if (agent && !list.includes(agent)) list.push(agent);
    return list.sort((a, b) => agentName(a).localeCompare(agentName(b)));
  }, [summary.agents, agent]);

  const updatedLabel = useMemo(() => {
    if (!query.dataUpdatedAt) return undefined;
    const minutes = Math.floor((now - query.dataUpdatedAt) / 60_000);
    return minutes < 1
      ? t("usage.updatedJustNow", { defaultValue: "刚刚更新" })
      : t("usage.updatedMinutesAgo", {
          defaultValue: "{{count}} 分钟前更新",
          count: minutes,
        });
  }, [now, query.dataUpdatedAt, t]);

  const rangeLabels: Record<UsageRange, string> = {
    today: t("usage.rangeTodayLabel", { defaultValue: "今天" }),
    "7d": t("usage.range7d", { defaultValue: "7 天" }),
    "30d": t("usage.range30d", { defaultValue: "30 天" }),
    all: t("usage.rangeAll", { defaultValue: "全部" }),
  };

  const fmtMoney = (usd: number) => money(usd, usd >= 100 ? 0 : 2);
  const totals = summary.totals;
  const hasData = (query.data?.length ?? 0) > 0;

  const header = (
    <AppPageHeader
      icon={<ChartColumn className="h-5 w-5" strokeWidth={1.5} />}
      title={t("usage.pageTitle", { defaultValue: "用量" })}
      titleExtra={
        <HelpTip title={t("usage.pageTitle", { defaultValue: "用量" })}>
          {t("usage.pageHelp", {
            defaultValue:
              "统计各 Agent 本地会话里记录的 Token。会话没记录费用的，按模型价格估算，仅供参考；价格可以在「价格」里修改。",
          })}
        </HelpTip>
      }
      actions={
        <>
          <button
            type="button"
            onClick={() => setPricingOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-control border border-border-strong bg-surface pe-3 ps-2.5 text-body font-medium text-fg-1 transition-colors hover:bg-subtle"
          >
            <Tag aria-hidden="true" className="h-3.5 w-3.5 text-fg-2" />
            {t("modelPricing.headerButton", { defaultValue: "价格" })}
          </button>
          <PricingDialog
            open={pricingOpen}
            onClose={() => setPricingOpen(false)}
          />
          <button
            type="button"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
            className="inline-flex h-8 items-center gap-1.5 rounded-control border border-border-strong bg-surface pe-3 ps-2.5 text-body font-medium tabular-nums text-fg-1 transition-colors hover:bg-subtle disabled:text-fg-2"
          >
            <RefreshCw
              aria-hidden="true"
              className={cn(
                "h-3.5 w-3.5 text-fg-2",
                query.isFetching && "motion-safe:animate-spin",
              )}
            />
            {query.isFetching
              ? t("usage.refreshing", { defaultValue: "正在统计…" })
              : (updatedLabel ?? t("usage.refresh", { defaultValue: "刷新" }))}
          </button>
        </>
      }
    />
  );

  if (query.isLoading || (!hasData && query.isFetching)) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-body text-fg-2">
          <Loader2 className="h-5 w-5 animate-spin text-fg-3" />
          {t("usage.loading", {
            defaultValue: "正在统计会话用量，第一次需要解析全部会话，稍等片刻…",
          })}
        </div>
      </div>
    );
  }

  if (!hasData) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {header}
        <div className="mx-auto mt-16 flex max-w-[440px] flex-col items-center gap-3 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-fg-2">
            <ChartColumn className="h-5 w-5" strokeWidth={1.5} />
          </span>
          <p className="m-0 text-section text-fg-1">
            {query.isError
              ? t("usage.loadFailed", { defaultValue: "统计失败" })
              : t("usage.emptyTitle", { defaultValue: "还没有用量记录" })}
          </p>
          <p className="m-0 text-body text-fg-2">
            {query.isError
              ? String(query.error)
              : t("usage.emptyBody", {
                  defaultValue:
                    "本机会话里没有找到 Token 记录。用 Agent 对话后再来看看。",
                })}
          </p>
        </div>
      </div>
    );
  }

  const tokenParts: { label: string; value: number }[] = [
    {
      label: t("usage.freshInput", { defaultValue: "新增输入" }),
      value: totals.inputTokens,
    },
    {
      label: t("usage.outputTokens", { defaultValue: "输出" }),
      value: totals.outputTokens,
    },
    {
      label: t("usage.cacheCreationTokens", { defaultValue: "缓存写入" }),
      value: totals.cacheWriteTokens,
    },
    {
      label: t("usage.cacheReadTokens", { defaultValue: "缓存命中" }),
      value: totals.cacheReadTokens,
    },
  ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {header}
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 px-6 py-2">
        <SegmentedControl<UsageRange>
          aria-label={t("usage.rangeLabel", { defaultValue: "时间范围" })}
          value={range}
          onValueChange={setRange}
          className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
          items={USAGE_RANGES.map((value) => ({
            value,
            label: rangeLabels[value],
          }))}
        />
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
        <div
          role="group"
          aria-label={t("usage.agentFilter", { defaultValue: "按 Agent 筛选" })}
          className="flex h-8 shrink-0 items-center gap-0.5 rounded-[8px] border border-border-strong bg-surface p-[2px]"
        >
          <button
            type="button"
            aria-pressed={agent === null}
            onClick={() => setAgent(null)}
            className={chipClass(agent === null)}
          >
            {t("usage.appFilter.all", { defaultValue: "全部" })}
          </button>
          {agents.map((id) => (
            <HoverTip key={id} content={agentName(id)}>
              <button
                type="button"
                aria-pressed={agent === id}
                aria-label={agentName(id)}
                onClick={() => setAgent(agent === id ? null : id)}
                className={cn(
                  chipClass(agent === id),
                  "w-[30px] justify-center px-0",
                )}
              >
                {isSessionAppId(id) && (
                  <AppGlyph
                    app={id}
                    size={16}
                    badgeClassName={agent === id ? "bg-subtle" : "bg-surface"}
                  />
                )}
              </button>
            </HoverTip>
          ))}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 pb-6 pt-1">
        <section className="shrink-0 overflow-hidden rounded-panel border border-border bg-surface">
          <div className="grid grid-cols-4 divide-x divide-border border-b border-border">
            <MetricCell
              label={t("usage.totalCost", { defaultValue: "费用" })}
              value={fmtMoney(totals.costUsd)}
              title={moneyTitle(totals.costUsd, 4)}
              selected={metric === "cost"}
              onSelect={() => setMetric("cost")}
            />
            <MetricCell
              label={t("usage.totalRequests", { defaultValue: "请求数" })}
              value={fmtInt(totals.requests, locale)}
              selected={metric === "requests"}
              onSelect={() => setMetric("requests")}
            />
            <MetricCell
              label={t("usage.tokens", { defaultValue: "Token" })}
              value={formatTokensCompact(totalTokens(totals), locale)}
              title={fmtInt(totalTokens(totals), locale)}
              selected={metric === "tokens"}
              onSelect={() => setMetric("tokens")}
            />
            <MetricCell
              label={t("usage.cacheHitRate", { defaultValue: "缓存命中率" })}
              value={formatHitRatePercent(cacheHitRate(totals))}
            />
          </div>
          <button
            type="button"
            aria-expanded={tokensOpen}
            onClick={() => setTokensOpen((open) => !open)}
            className="flex w-full items-center justify-center gap-1 border-b border-border py-1 text-caption text-fg-3 transition-colors hover:bg-subtle hover:text-fg-1"
          >
            {t("usage.tokenBreakdown", { defaultValue: "Token 构成" })}
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 transition-transform",
                tokensOpen && "rotate-180",
              )}
            />
          </button>
          {tokensOpen && (
            <div className="grid grid-cols-4 divide-x divide-border border-b border-border">
              {tokenParts.map((part) => (
                <div
                  key={part.label}
                  className="flex flex-col gap-0.5 px-4 py-2.5"
                >
                  <span className="text-caption text-fg-3">{part.label}</span>
                  <span
                    className="text-section tabular-nums text-fg-2"
                    title={fmtInt(part.value, locale)}
                  >
                    {formatTokensCompact(part.value, locale)}
                  </span>
                </div>
              ))}
            </div>
          )}
          {daily ? (
            <UsageHeatmap
              byDay={daily.byDay}
              first={daily.first}
              metric={metric}
              locale={locale}
              fmtMoney={fmtMoney}
            />
          ) : (
            <TrendChart
              series={summary.series}
              metric={metric}
              locale={locale}
              fmtMoney={fmtMoney}
              formatValue={(value) =>
                metric === "cost"
                  ? fmtMoney(value)
                  : metric === "tokens"
                    ? formatTokensCompact(value, locale)
                    : fmtInt(value, locale)
              }
            />
          )}
          {totals.unpricedRequests > 0 && (
            <p className="m-0 border-t border-border px-4 py-2 text-caption text-fg-3">
              {t("usage.unpricedNote", {
                defaultValue:
                  "有 {{count}} 次回复的模型不在价格表里，费用未计入（Token 照常统计）。",
                count: totals.unpricedRequests,
              })}{" "}
              <button
                type="button"
                onClick={() => setPricingOpen(true)}
                className="text-action-text hover:underline"
              >
                {t("modelPricing.fillPrices", { defaultValue: "补充价格" })}
              </button>
            </p>
          )}
        </section>

        <section className="flex shrink-0 flex-col overflow-hidden rounded-panel border border-border bg-surface">
          <div className="flex h-11 items-center gap-4 border-b border-border px-4">
            {TABS.map((id) => {
              const count =
                id === "agents"
                  ? summary.byAgent.length
                  : id === "models"
                    ? summary.byModel.length
                    : summary.bySession.length;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tab === id}
                  onClick={() => setTab(id)}
                  className={cn(
                    "relative inline-flex h-full items-center gap-1.5 text-body transition-colors",
                    tab === id
                      ? "font-semibold text-fg-1 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-fg-1"
                      : "font-medium text-fg-2 hover:text-fg-1",
                  )}
                >
                  {id === "agents"
                    ? t("usage.byAgent", { defaultValue: "按 Agent" })
                    : id === "models"
                      ? t("usage.byModel", { defaultValue: "按模型" })
                      : t("usage.bySession", { defaultValue: "按会话" })}
                  <span className="rounded-[4px] bg-subtle px-1.5 text-caption font-medium tabular-nums text-fg-3">
                    {fmtInt(count, locale)}
                  </span>
                </button>
              );
            })}
          </div>
          <UsageTable
            locale={locale}
            fmtMoney={fmtMoney}
            nameHeader={
              tab === "agents"
                ? "Agent"
                : tab === "models"
                  ? t("usage.model", { defaultValue: "模型" })
                  : t("usage.session", { defaultValue: "会话" })
            }
            rows={
              tab === "agents"
                ? summary.byAgent
                : tab === "models"
                  ? summary.byModel
                  : summary.bySession.slice(0, SESSION_ROWS)
            }
            onRowClick={
              tab === "sessions"
                ? (row) => {
                    const item = summary.bySession.find(
                      (s) => s.key === row.key,
                    );
                    if (item) onOpenSession(item.session);
                  }
                : undefined
            }
            renderName={(row) => {
              if (tab === "agents") {
                return (
                  <span className="flex min-w-0 items-center gap-2">
                    {isSessionAppId(row.key) && (
                      <AppGlyph app={row.key} size={15} />
                    )}
                    <span className="truncate">{agentName(row.key)}</span>
                  </span>
                );
              }
              if (tab === "models") {
                return (
                  <span className="truncate font-mono text-caption">
                    {row.key ||
                      t("usage.unknownModel", {
                        defaultValue: "（未记录模型）",
                      })}
                  </span>
                );
              }
              const session = summary.bySession.find(
                (item) => item.key === row.key,
              )!.session;
              return (
                <button
                  type="button"
                  className="flex min-w-0 items-center gap-2 text-left hover:underline"
                  title={session.projectDir}
                >
                  {isSessionAppId(session.providerId) && (
                    <AppGlyph app={session.providerId} size={15} />
                  )}
                  <span className="truncate">
                    {session.title?.trim() ||
                      t("usage.untitledSession", {
                        defaultValue: "未命名会话",
                      })}
                  </span>
                </button>
              );
            }}
          />
          {tab === "sessions" && summary.bySession.length > SESSION_ROWS && (
            <p className="m-0 border-t border-border px-4 py-2 text-caption text-fg-3">
              {t("usage.sessionsTruncated", {
                defaultValue: "只显示费用最高的 {{count}} 个会话。",
                count: SESSION_ROWS,
              })}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

const chipClass = (pressed: boolean) =>
  cn(
    "relative inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2 text-body transition-colors duration-150",
    pressed
      ? "bg-subtle font-semibold text-fg-1"
      : "font-medium text-fg-2 hover:text-fg-1",
  );

function MetricCell({
  label,
  value,
  title,
  selected,
  onSelect,
}: {
  label: string;
  value: string;
  title?: string;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const body = (
    <>
      <span
        className={cn(
          "truncate text-caption",
          selected ? "text-fg-1" : "text-fg-2",
        )}
      >
        {label}
      </span>
      <span
        className={cn(
          "truncate text-metric tabular-nums",
          selected ? "text-fg-1" : "text-fg-2",
        )}
        title={title}
      >
        {value}
      </span>
    </>
  );
  if (!onSelect) {
    return (
      <div className="flex min-w-0 flex-col gap-0.5 px-4 pb-3.5 pt-2.5">
        {body}
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex min-w-0 flex-col gap-0.5 px-4 pb-3.5 pt-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected ? "shadow-[inset_0_-2px_0_var(--text-1)]" : "hover:bg-sidebar",
      )}
    >
      {body}
    </button>
  );
}

function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const CHART_HEIGHT = 180;
const AXIS_WIDTH = 56;
const LABEL_HEIGHT = 22;

/** 刻度取 1 / 2 / 5 × 10ⁿ 的整数倍，最多 4 格 */
const niceMax = (value: number) => {
  if (value <= 0) return 1;
  const raw = value / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].find((m) => m * power >= raw)! * power;
  return step * 4;
};

function TrendChart({
  series,
  metric,
  locale,
  formatValue,
  fmtMoney,
}: {
  series: SeriesPoint[];
  metric: UsageMetric;
  locale: string;
  formatValue: (value: number) => string;
  fmtMoney: (usd: number) => string;
}) {
  const { t } = useTranslation();
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const values = series.map((point) => metricValue(point.totals, metric));
  const max = niceMax(Math.max(0, ...values));
  const plotWidth = Math.max(0, width - AXIS_WIDTH - 16);
  const slot = series.length ? plotWidth / series.length : 0;
  const barWidth = Math.max(1, Math.min(28, slot * 0.7));
  const plotHeight = CHART_HEIGHT - LABEL_HEIGHT - 12;

  const label = (point: SeriesPoint, long = false) => {
    const date = new Date(point.start);
    if (point.unit === "hour") {
      return `${String(date.getHours()).padStart(2, "0")}:00`;
    }
    if (point.unit === "month") {
      return date.toLocaleDateString(locale, {
        year: "numeric",
        month: "short",
      });
    }
    return date.toLocaleDateString(
      locale,
      long
        ? { year: "numeric", month: "short", day: "numeric", weekday: "short" }
        : { month: "numeric", day: "numeric" },
    );
  };
  const labelEvery = Math.max(
    1,
    Math.ceil(series.length / Math.max(1, plotWidth / 56)),
  );
  const hovered = hover !== null ? series[hover] : undefined;

  return (
    <div
      ref={ref}
      className="relative px-2 pb-2 pt-4"
      style={{ height: CHART_HEIGHT + 16 }}
    >
      {width > 0 && series.length > 0 && (
        <svg
          width={width - 16}
          height={CHART_HEIGHT}
          role="img"
          aria-label={t("usage.trend", { defaultValue: "用量趋势" })}
        >
          {[0, 1, 2, 3, 4].map((i) => {
            const y = 6 + plotHeight - (plotHeight * i) / 4;
            return (
              <g key={i}>
                <line
                  x1={AXIS_WIDTH}
                  x2={width - 16}
                  y1={y}
                  y2={y}
                  className="stroke-border"
                  strokeDasharray={i ? "3 3" : undefined}
                />
                <text
                  x={AXIS_WIDTH - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-fg-3 text-[10px] tabular-nums"
                >
                  {formatValue((max * i) / 4)}
                </text>
              </g>
            );
          })}
          {series.map((point, i) => {
            const value = values[i];
            const h = (value / max) * plotHeight;
            const x = AXIS_WIDTH + slot * i + (slot - barWidth) / 2;
            return (
              <g key={point.start}>
                <rect
                  x={AXIS_WIDTH + slot * i}
                  y={0}
                  width={slot}
                  height={plotHeight + 6}
                  className={cn(
                    "fill-transparent",
                    hover === i && "fill-[var(--bg-subtle)]",
                  )}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                />
                {value > 0 && (
                  <rect
                    x={x}
                    y={6 + plotHeight - h}
                    width={barWidth}
                    height={Math.max(1, h)}
                    rx={Math.min(3, barWidth / 3)}
                    className="pointer-events-none fill-[var(--action-bg)]"
                    opacity={hover === null || hover === i ? 1 : 0.55}
                  />
                )}
                {i % labelEvery === 0 && (
                  <text
                    x={AXIS_WIDTH + slot * i + slot / 2}
                    y={CHART_HEIGHT - 4}
                    textAnchor="middle"
                    className="fill-fg-3 text-[10px]"
                  >
                    {label(point)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {hovered && hover !== null && (
        <div
          className="pointer-events-none absolute top-1 z-10"
          style={{
            left: Math.min(
              Math.max(8, AXIS_WIDTH + slot * hover + slot / 2 - 80),
              Math.max(8, width - 180),
            ),
          }}
        >
          <UsageTooltipCard
            heading={label(hovered, true)}
            totals={hovered.totals}
            locale={locale}
            fmtMoney={fmtMoney}
          />
        </div>
      )}
    </div>
  );
}

function UsageTable<T extends UsageRow>({
  rows,
  nameHeader,
  renderName,
  onRowClick,
  locale,
  fmtMoney,
}: {
  rows: T[];
  nameHeader: string;
  renderName: (row: T) => React.ReactNode;
  /** 整行可点；行内的名称按钮负责键盘焦点，点击冒泡到这里 */
  onRowClick?: (row: T) => void;
  locale: string;
  fmtMoney: (usd: number) => string;
}) {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return (
      <p className="m-0 px-4 py-8 text-center text-body text-fg-3">
        {t("usage.noDataInRange", { defaultValue: "这个时间范围内没有用量" })}
      </p>
    );
  }
  const tokens = (value: number) => (
    <span title={fmtInt(value, locale)}>
      {formatTokensCompact(value, locale)}
    </span>
  );
  return (
    <table className="w-full table-fixed border-collapse text-body">
      <thead>
        <tr className="h-9 border-b border-border text-caption text-fg-3">
          <th className="w-[34%] px-4 text-left font-medium">{nameHeader}</th>
          <th className="px-2 text-right font-medium">
            {t("usage.totalRequests", { defaultValue: "请求数" })}
          </th>
          <th className="px-2 text-right font-medium">
            {t("usage.freshInput", { defaultValue: "新增输入" })}
          </th>
          <th className="px-2 text-right font-medium">
            {t("usage.outputTokens", { defaultValue: "输出" })}
          </th>
          <th className="px-2 text-right font-medium">
            {t("usage.cacheReadTokens", { defaultValue: "缓存命中" })}
          </th>
          <th className="px-2 text-right font-medium">
            {t("usage.cacheCreationTokens", { defaultValue: "缓存写入" })}
          </th>
          <th className="px-4 text-right font-medium">
            {t("usage.totalCost", { defaultValue: "费用" })}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr
            key={row.key}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
            className={cn(
              "h-9 border-b border-border last:border-b-0 hover:bg-sidebar",
              onRowClick && "cursor-pointer",
            )}
          >
            <td className="min-w-0 px-4 text-fg-1">{renderName(row)}</td>
            <td className="px-2 text-right tabular-nums text-fg-2">
              {fmtInt(row.totals.requests, locale)}
            </td>
            <td className="px-2 text-right tabular-nums text-fg-2">
              {tokens(row.totals.inputTokens)}
            </td>
            <td className="px-2 text-right tabular-nums text-fg-2">
              {tokens(row.totals.outputTokens)}
            </td>
            <td className="px-2 text-right tabular-nums text-fg-2">
              {tokens(row.totals.cacheReadTokens)}
            </td>
            <td className="px-2 text-right tabular-nums text-fg-2">
              {tokens(row.totals.cacheWriteTokens)}
            </td>
            <td className="px-4 text-right font-medium tabular-nums text-fg-1">
              {fmtMoney(row.totals.costUsd)}
              {row.totals.unpricedRequests > 0 && (
                <span
                  className="ms-0.5 text-fg-3"
                  title={t("usage.partiallyUnpriced", {
                    defaultValue: "部分模型不在价格表里，未计入",
                  })}
                >
                  *
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
