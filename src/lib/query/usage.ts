/** 本应用不统计用量；阅读页页头的用量摘要始终为空。 */
export interface SessionUsageSummary {
  totalRequests: number;
  totalCost: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens: number;
  realTotalTokens: number;
}

export const useSessionUsageSummary = (
  _providerId: string,
  _sessionId: string,
): { data: SessionUsageSummary | undefined } => ({ data: undefined });
