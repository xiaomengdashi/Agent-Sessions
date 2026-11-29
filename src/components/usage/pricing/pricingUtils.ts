import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useUsageStatsQuery } from "@/lib/query";

/** 「$4.00」「$0.075」：至少两位小数，多余的 0 去掉，最多 4 位 */
export function formatUnitPrice(value: number): string {
  const fixed = value.toFixed(4).replace(/0+$/, "");
  const [whole, frac = ""] = fixed.split(".");
  return `$${whole}.${frac.padEnd(2, "0")}`;
}

/** 与后端匹配时的写法一致：去掉 `provider/` 前缀和 `:tag`、小写 */
export function normalizeModelId(model: string): string {
  return model
    .slice(model.lastIndexOf("/") + 1)
    .split(":")[0]
    .trim()
    .toLowerCase();
}

export interface UnpricedModel {
  /** 会话里记录的原始模型名 */
  model: string;
  requests: number;
}

/** 用量里没算上费用的模型（按次数从多到少）；没记录模型名的回复单独计数 */
export function useUnpricedModels() {
  const { data } = useUsageStatsQuery();
  return useMemo(() => {
    const counts = new Map<string, number>();
    let unnamed = 0;
    for (const session of data ?? []) {
      for (const bucket of session.buckets) {
        if (bucket.unpricedRequests === 0) continue;
        if (!bucket.model.trim()) {
          unnamed += bucket.unpricedRequests;
          continue;
        }
        counts.set(
          bucket.model,
          (counts.get(bucket.model) ?? 0) + bucket.unpricedRequests,
        );
      }
    }
    const models: UnpricedModel[] = [...counts]
      .map(([model, requests]) => ({ model, requests }))
      .sort((a, b) => b.requests - a.requests);
    return { models, unnamed };
  }, [data]);
}

/** 价格改了：价格表和用量（费用按新价格重算）都要重新取 */
export function useRefreshAfterPricingChange() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["modelPricing"] });
    void queryClient.invalidateQueries({ queryKey: ["usageStats"] });
  };
}
