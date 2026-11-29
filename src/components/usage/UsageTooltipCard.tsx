import { useTranslation } from "react-i18next";
import { totalTokens, type UsageTotals } from "./aggregate";
import { fmtInt, formatTokensCompact } from "./format";

/** 趋势图、热力图悬停时的卡片：标题 + 费用 / 请求数 / Token */
export function UsageTooltipCard({
  heading,
  totals,
  locale,
  fmtMoney,
}: {
  heading: string;
  totals: UsageTotals;
  locale: string;
  fmtMoney: (usd: number) => string;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-w-[160px] rounded-panel border border-border bg-surface px-3 py-2 text-caption shadow-v7-md">
      <div className="mb-1 font-medium text-fg-1">{heading}</div>
      <TooltipRow
        label={t("usage.totalCost", { defaultValue: "费用" })}
        value={fmtMoney(totals.costUsd)}
      />
      <TooltipRow
        label={t("usage.totalRequests", { defaultValue: "请求数" })}
        value={fmtInt(totals.requests, locale)}
      />
      <TooltipRow
        label={t("usage.tokens", { defaultValue: "Token" })}
        value={formatTokensCompact(totalTokens(totals), locale)}
      />
    </div>
  );
}

function TooltipRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <span className="text-fg-3">{label}</span>
      <span className="tabular-nums text-fg-1">{value}</span>
    </div>
  );
}
