import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { appApi, type AppSettings } from "@/lib/api";
import type { UsageDisplaySettings } from "@/types";

export type Settings = AppSettings & { usageDisplay?: UsageDisplaySettings };

export const useSettingsQuery = () =>
  useQuery<Settings>({
    queryKey: ["settings"],
    queryFn: () => appApi.getSettings(),
    staleTime: Infinity,
  });

export const AUTO_REFRESH_INTERVALS_SECS = [10, 30, 60, 300] as const;
export const DEFAULT_AUTO_REFRESH_SECS = 30;

/** 自动刷新的间隔（毫秒）；关闭时为 false，可直接给 TanStack Query 的 refetchInterval */
export const useAutoRefreshInterval = (): number | false => {
  const { data } = useSettingsQuery();
  if (!data || data.autoRefreshEnabled === false) return false;
  const secs = data.autoRefreshIntervalSecs;
  return (secs && secs >= 5 ? secs : DEFAULT_AUTO_REFRESH_SECS) * 1000;
};

/** 先改缓存，再落盘 */
export function useSettings() {
  const queryClient = useQueryClient();

  const updateSettings = useCallback(
    (updates: Partial<Settings>) => {
      queryClient.setQueryData<Settings>(["settings"], (current) => ({
        sessionContentSearchEnabled: false,
        ...current,
        ...updates,
      }));
    },
    [queryClient],
  );

  const autoSaveSettings = useCallback(
    async (updates: Partial<Settings>) => {
      const current =
        queryClient.getQueryData<Settings>(["settings"]) ??
        (await appApi.getSettings());
      const next = { ...current, ...updates };
      const saved = await appApi.saveSettings(next);
      queryClient.setQueryData(["settings"], saved);
      return true;
    },
    [queryClient],
  );

  return { updateSettings, autoSaveSettings };
}
