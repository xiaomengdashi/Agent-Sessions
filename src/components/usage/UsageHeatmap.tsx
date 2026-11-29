import { Fragment, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  dayKey,
  emptyTotals,
  metricValue,
  totalTokens,
  type UsageMetric,
  type UsageTotals,
} from "./aggregate";
import { formatTokensCompact } from "./format";
import { UsageTooltipCard } from "./UsageTooltipCard";

const WEEKS = 53;
const DAY_MS = 86_400_000;
/** 0 档用底色，1–4 档是 index.css 里的 --heat-1…4（深浅色各一套） */
const LEVELS = [0, 1, 2, 3, 4];

interface DayCell {
  key: string;
  date: Date;
  totals: UsageTotals;
  /** 按当前指标分档的值；null = 这天没有用量 */
  value: number | null;
  future: boolean;
}

/** 一段 53 周：最新一段右端是本周，更早的段首尾相接往前排 */
interface SpanGrid {
  start: Date;
  end: Date;
  weeks: DayCell[][];
  monthLabels: (number | null)[];
  totals: UsageTotals;
}

interface HoverState {
  cell: DayCell;
  /** 相对热力图容器的格子顶部中点 */
  x: number;
  y: number;
}

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/** 周一为一周第一天：0 = 周一 … 6 = 周日 */
const weekdayIndex = (date: Date) => (date.getDay() + 6) % 7;

/** 两个本地日期相差的天数（按 UTC 日历算，不受夏令时影响） */
const daysBetween = (from: Date, to: Date) =>
  Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
      Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
      DAY_MS,
  );

/** 第 index 段的起点（周一）：第 0 段往前 52 周凑满 53 列、右端是本周；再往前每段 53 周 */
function spanStart(today: Date, index: number): Date {
  const thisMonday = addDays(today, -weekdayIndex(today));
  return addDays(thisMonday, -((WEEKS - 1) * 7 + index * WEEKS * 7));
}

/** 最早有用量的那天落在第几段，就一共几段 */
function spanCountFor(first: number | null, today: Date): number {
  if (first === null) return 1;
  const before = daysBetween(new Date(first), spanStart(today, 0));
  return before > 0 ? 1 + Math.ceil(before / (WEEKS * 7)) : 1;
}

const addInto = (target: UsageTotals, source: UsageTotals) => {
  target.requests += source.requests;
  target.inputTokens += source.inputTokens;
  target.outputTokens += source.outputTokens;
  target.cacheReadTokens += source.cacheReadTokens;
  target.cacheWriteTokens += source.cacheWriteTokens;
  target.costUsd += source.costUsd;
  target.unpricedRequests += source.unpricedRequests;
};

function buildSpan(
  index: number,
  byDay: Map<string, UsageTotals>,
  metric: UsageMetric,
  today: Date,
): SpanGrid {
  const start = spanStart(today, index);
  const end = index === 0 ? today : addDays(spanStart(today, index - 1), -1);
  const weeks: DayCell[][] = [];
  const totals = emptyTotals();
  for (let w = 0; w < WEEKS; w++) {
    const column: DayCell[] = [];
    for (let d = 0; d < 7; d++) {
      const date = addDays(start, w * 7 + d);
      const key = dayKey(date);
      const day = byDay.get(key) ?? emptyTotals();
      const value = metricValue(day, metric);
      addInto(totals, day);
      column.push({
        key,
        date,
        totals: day,
        value: value > 0 ? value : null,
        future: date.getTime() > today.getTime(),
      });
    }
    weeks.push(column);
  }
  return { start, end, weeks, monthLabels: monthLabelsOf(weeks), totals };
}

/** 第一列的月份标签离下一个标签至少隔这么多列，否则会叠在一起 */
const FIRST_LABEL_MIN_COLUMNS = 3;

/** 某一列包含当月 1 号时标出月份；第一列也标所在月份，除非紧跟着就是下个月的标签 */
function monthLabelsOf(weeks: { date: Date }[][]): (number | null)[] {
  const labels = weeks.map((column) => {
    const first = column.find((cell) => cell.date.getDate() === 1);
    return first ? first.date.getMonth() + 1 : null;
  });
  if (labels.length > 0 && labels[0] == null) {
    const next = labels.findIndex((label) => label != null);
    if (next === -1 || next >= FIRST_LABEL_MIN_COLUMNS) {
      labels[0] = weeks[0][0].date.getMonth() + 1;
    }
  }
  return labels;
}

/** 按有用量的天的四分位分档，避免个别高峰日把其余格子都压成最浅 */
function buildThresholds(values: (number | null)[]): number[] {
  const sorted = values
    .filter((v): v is number => v != null)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return [Infinity, Infinity, Infinity];
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return [at(0.25), at(0.5), at(0.75)];
}

function levelOf(value: number | null, thresholds: number[]): number {
  if (value == null) return 0;
  if (value <= thresholds[0]) return 1;
  if (value <= thresholds[1]) return 2;
  if (value <= thresholds[2]) return 3;
  return 4;
}

const cellStyle = (level: number) =>
  level === 0 ? undefined : { backgroundColor: `var(--heat-${level})` };

/** 「全部」范围的每日用量热力图（参考 cc-switch）：默认最近 53 周，可展开更早的段 */
export function UsageHeatmap({
  byDay,
  first,
  metric,
  locale,
  fmtMoney,
}: {
  byDay: Map<string, UsageTotals>;
  first: number | null;
  metric: UsageMetric;
  locale: string;
  fmtMoney: (usd: number) => string;
}) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverState | null>(null);
  // 不记住，每次进来都是收起
  const [showEarlier, setShowEarlier] = useState(false);

  const heat = useMemo(() => {
    const today = startOfDay(new Date());
    const spans = Array.from({ length: spanCountFor(first, today) }, (_, i) =>
      buildSpan(i, byDay, metric, today),
    );
    // 所有段一起分档，上下几段的深浅才能直接比
    const thresholds = buildThresholds(
      spans.flatMap((span) => span.weeks.flat()).map((cell) => cell.value),
    );
    return { spans, thresholds };
  }, [byDay, first, metric]);

  const visibleSpans = showEarlier ? heat.spans : heat.spans.slice(0, 1);
  const earlierCount = heat.spans.length - 1;
  const formatDay = (date: Date) =>
    date.toLocaleDateString(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  const weekdayLabels = useMemo(
    // 2024-01-01 是周一
    () =>
      Array.from({ length: 7 }, (_, d) =>
        new Date(2024, 0, 1 + d).toLocaleDateString(locale, {
          weekday: "short",
        }),
      ),
    [locale],
  );

  const showTooltip = (cell: DayCell, target: HTMLElement) => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box) return;
    const rect = target.getBoundingClientRect();
    setHover({
      cell,
      x: rect.left + rect.width / 2 - box.left,
      y: rect.top - box.top,
    });
  };

  return (
    <div ref={containerRef} className="relative px-4 pb-3 pt-4">
      {visibleSpans.map((span, index) => (
        <div
          key={dayKey(span.start)}
          className={index === 0 ? undefined : "mt-4"}
        >
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h3 className="m-0 text-body font-semibold tabular-nums text-fg-1">
              {`${formatDay(span.start)} – ${formatDay(span.end)}`}
            </h3>
            <span className="text-caption tabular-nums text-fg-3">
              {t("usage.heatmap.spanSummary", {
                defaultValue:
                  "{{tokens}} Token · {{requests}} 次请求 · {{cost}}",
                tokens: formatTokensCompact(totalTokens(span.totals), locale),
                requests: formatTokensCompact(span.totals.requests, locale),
                cost: fmtMoney(span.totals.costUsd),
              })}
            </span>
          </div>
          <div
            className="mt-1.5 grid items-center gap-[3px]"
            style={{
              gridTemplateColumns: `max-content repeat(${WEEKS}, minmax(0, 1fr))`,
            }}
          >
            <span />
            {span.weeks.map((_, w) => (
              <span
                key={`m${w}`}
                className="h-4 overflow-visible whitespace-nowrap text-badge leading-4 text-fg-3"
              >
                {span.monthLabels[w] != null
                  ? new Date(
                      2024,
                      span.monthLabels[w]! - 1,
                      1,
                    ).toLocaleDateString(locale, {
                      month: "short",
                    })
                  : ""}
              </span>
            ))}
            {weekdayLabels.map((label, d) => (
              <Fragment key={`r${d}`}>
                <span className="pe-1.5 text-badge leading-none text-fg-3">
                  {d % 2 === 0 ? label : ""}
                </span>
                {span.weeks.map((column) => {
                  const cell = column[d];
                  const level = levelOf(cell.value, heat.thresholds);
                  return (
                    <div
                      key={cell.key}
                      onMouseEnter={
                        cell.future
                          ? undefined
                          : (event) => showTooltip(cell, event.currentTarget)
                      }
                      onMouseLeave={() => setHover(null)}
                      className={cn(
                        "aspect-square w-full rounded-[3px]",
                        !cell.future && level === 0 && "bg-subtle",
                      )}
                      style={cell.future ? undefined : cellStyle(level)}
                    />
                  );
                })}
              </Fragment>
            ))}
          </div>
        </div>
      ))}

      {hover && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20"
          style={{
            left: hover.x,
            top: hover.y - 8,
            // 靠近左右边缘时往里收，别被裁掉
            transform: `translate(${
              hover.x < 110
                ? "-15%"
                : hover.x > (containerRef.current?.clientWidth ?? 0) - 110
                  ? "-85%"
                  : "-50%"
            }, -100%)`,
          }}
        >
          <UsageTooltipCard
            heading={hover.cell.date.toLocaleDateString(locale, {
              year: "numeric",
              month: "long",
              day: "numeric",
              weekday: "short",
            })}
            totals={hover.cell.totals}
            locale={locale}
            fmtMoney={fmtMoney}
          />
        </div>
      )}

      <div className="mt-2 flex items-center gap-1.5 text-badge text-fg-3">
        {earlierCount > 0 && (
          <Button
            type="button"
            variant="quiet"
            size="compact"
            aria-expanded={showEarlier}
            onClick={() => setShowEarlier((open) => !open)}
            className="-ms-2 gap-1 pe-2 ps-2 text-caption text-fg-2"
          >
            {showEarlier
              ? t("usage.heatmap.showLess", { defaultValue: "收起" })
              : t("usage.heatmap.showMore", { defaultValue: "显示更多" })}
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 transition-transform duration-150",
                showEarlier && "rotate-180",
              )}
            />
          </Button>
        )}
        <div className="flex-1" />
        {t("usage.heatmap.less", { defaultValue: "少" })}
        {LEVELS.map((level) => (
          <span
            key={level}
            className={cn(
              "h-2.5 w-2.5 rounded-[2px]",
              level === 0 && "bg-subtle",
            )}
            style={cellStyle(level)}
          />
        ))}
        {t("usage.heatmap.more", { defaultValue: "多" })}
      </div>
    </div>
  );
}
