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
