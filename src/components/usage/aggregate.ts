import type { SessionUsage, UsageBucket } from "@/types";

export const USAGE_RANGES = ["today", "7d", "30d", "all"] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export const USAGE_METRICS = ["cost", "requests", "tokens"] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  unpricedRequests: number;
}

export const emptyTotals = (): UsageTotals => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  unpricedRequests: 0,
});

const addBucket = (totals: UsageTotals, bucket: UsageBucket) => {
  totals.requests += bucket.requests;
  totals.inputTokens += bucket.inputTokens;
  totals.outputTokens += bucket.outputTokens;
  totals.cacheReadTokens += bucket.cacheReadTokens;
  totals.cacheWriteTokens += bucket.cacheWriteTokens;
  totals.costUsd += bucket.costUsd;
  totals.unpricedRequests += bucket.unpricedRequests;
};

export const totalTokens = (t: UsageTotals) =>
  t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;

/** 缓存命中 / 全部输入（新增 + 缓存写入 + 缓存命中） */
export const cacheHitRate = (t: UsageTotals) => {
  const input = t.inputTokens + t.cacheReadTokens + t.cacheWriteTokens;
  return input > 0 ? t.cacheReadTokens / input : 0;
};

export const metricValue = (t: UsageTotals, metric: UsageMetric) =>
  metric === "cost"
    ? t.costUsd
    : metric === "requests"
      ? t.requests
      : totalTokens(t);

const startOfDay = (ms: number) => {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const addDays = (ms: number, days: number) => {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
};

const startOfMonth = (ms: number) => {
  const date = new Date(startOfDay(ms));
  date.setDate(1);
  return date.getTime();
};

const addMonths = (ms: number, months: number) => {
  const date = new Date(ms);
  date.setMonth(date.getMonth() + months);
  return date.getTime();
};

/** 范围的起点（本地时间）：今天零点 / 6 天前零点 / 29 天前零点 / 不限 */
export const rangeStart = (range: UsageRange, now: number) => {
  const today = startOfDay(now);
  switch (range) {
    case "today":
      return today;
    case "7d":
      return addDays(today, -6);
    case "30d":
      return addDays(today, -29);
    case "all":
      return -Infinity;
  }
};

export type SeriesUnit = "hour" | "day" | "month";

export interface SeriesPoint {
  start: number;
  unit: SeriesUnit;
  totals: UsageTotals;
}

export interface UsageRow {
  key: string;
  totals: UsageTotals;
}

export interface SessionUsageRow extends UsageRow {
  session: SessionUsage;
  lastHour: number;
}

export interface UsageSummary {
  totals: UsageTotals;
  byAgent: UsageRow[];
  byModel: UsageRow[];
  bySession: SessionUsageRow[];
  series: SeriesPoint[];
  /** 筛选前（只按时间）有用量的 Agent，给筛选条用 */
  agents: string[];
}

const sortRows = <T extends UsageRow>(rows: T[]) =>
  rows.sort(
    (a, b) =>
      b.totals.costUsd - a.totals.costUsd ||
      totalTokens(b.totals) - totalTokens(a.totals),
  );

/**
 * 把会话用量按范围、Agent 过滤后汇总：总计、按 Agent / 模型 / 会话的明细、趋势序列。
 * 「今天」按小时，7 / 30 天按天，「全部」跨度不超过 120 天按天、否则按月。
 */
export function summarizeUsage(
  stats: SessionUsage[],
  options: { range: UsageRange; agent: string | null; now: number },
): UsageSummary {
  const { range, agent, now } = options;
  const from = rangeStart(range, now);
  const totals = emptyTotals();
  const byAgent = new Map<string, UsageTotals>();
  const byModel = new Map<string, UsageTotals>();
  const bySession: SessionUsageRow[] = [];
  const agents = new Set<string>();
  const inRange: UsageBucket[] = [];

  for (const session of stats) {
    let sessionTotals: UsageTotals | null = null;
    let lastHour = 0;
    for (const bucket of session.buckets) {
      if (bucket.hour < from || bucket.hour > now) continue;
      agents.add(session.providerId);
      if (agent && session.providerId !== agent) continue;
      addBucket(totals, bucket);
      inRange.push(bucket);
      const agentTotals = byAgent.get(session.providerId) ?? emptyTotals();
      addBucket(agentTotals, bucket);
      byAgent.set(session.providerId, agentTotals);
      const modelTotals = byModel.get(bucket.model) ?? emptyTotals();
      addBucket(modelTotals, bucket);
      byModel.set(bucket.model, modelTotals);
      sessionTotals ??= emptyTotals();
      addBucket(sessionTotals, bucket);
      lastHour = Math.max(lastHour, bucket.hour);
    }
    if (sessionTotals) {
      bySession.push({
        key: `${session.providerId}:${session.sourcePath}`,
        totals: sessionTotals,
        session,
        lastHour,
      });
    }
  }

  return {
    totals,
    byAgent: sortRows([...byAgent].map(([key, t]) => ({ key, totals: t }))),
    byModel: sortRows([...byModel].map(([key, t]) => ({ key, totals: t }))),
    bySession: sortRows(bySession),
    series: buildSeries(inRange, range, from, now),
    agents: [...agents],
  };
}

/** 本地日期键：年-月-日 */
export const dayKey = (date: Date) =>
  `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

/** 按天汇总（热力图用）：不限时间，只按 Agent 过滤；first 是最早有用量那天的零点 */
export function dailyUsage(
  stats: SessionUsage[],
  agent: string | null,
): { byDay: Map<string, UsageTotals>; first: number | null } {
  const byDay = new Map<string, UsageTotals>();
  let first: number | null = null;
  for (const session of stats) {
    if (agent && session.providerId !== agent) continue;
    for (const bucket of session.buckets) {
      const key = dayKey(new Date(bucket.hour));
      const totals = byDay.get(key) ?? emptyTotals();
      addBucket(totals, bucket);
      byDay.set(key, totals);
      first = first === null ? bucket.hour : Math.min(first, bucket.hour);
    }
  }
  return { byDay, first: first === null ? null : startOfDay(first) };
}

function buildSeries(
  buckets: UsageBucket[],
  range: UsageRange,
  from: number,
  now: number,
): SeriesPoint[] {
  let start = from;
  if (!Number.isFinite(start)) {
    if (buckets.length === 0) return [];
    start = startOfDay(Math.min(...buckets.map((b) => b.hour)));
  }
  const unit: SeriesUnit =
    range === "today"
      ? "hour"
      : range === "all" && now - start > 120 * 86_400_000
        ? "month"
        : "day";
  const floor =
    unit === "hour"
      ? (ms: number) => ms - (ms % 3_600_000)
      : unit === "day"
        ? startOfDay
        : startOfMonth;
  const step =
    unit === "hour"
      ? (ms: number) => ms + 3_600_000
      : unit === "day"
        ? (ms: number) => addDays(ms, 1)
        : (ms: number) => addMonths(ms, 1);

  const points: SeriesPoint[] = [];
  const index = new Map<number, SeriesPoint>();
  for (let at = floor(start); at <= now; at = step(at)) {
    const point = { start: at, unit, totals: emptyTotals() };
    points.push(point);
    index.set(at, point);
  }
  for (const bucket of buckets) {
    const point = index.get(floor(bucket.hour));
    if (point) addBucket(point.totals, bucket);
  }
  return points;
}
