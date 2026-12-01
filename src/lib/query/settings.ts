import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { appApi, type AppId, type AppSettings } from "@/lib/api";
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

// 串行落盘：连续切换多个开关时按顺序写入，避免早发后到的响应把新状态覆盖回去。
let saveChain: Promise<void> = Promise.resolve();
let pendingSaveCount = 0;

const enqueueSettingsSave = async (
  queryClient: QueryClient,
  patch: (current: Settings) => Settings,
): Promise<Settings> => {
  const cached = queryClient.getQueryData<Settings>(["settings"]);
  const appliedOptimistically = Boolean(cached);
  if (cached) {
    queryClient.setQueryData<Settings>(["settings"], patch(cached));
  }

  pendingSaveCount += 1;
  let savedResult!: Settings;
  const run = async () => {
    try {
      const latest =
        queryClient.getQueryData<Settings>(["settings"]) ??
        (await appApi.getSettings());
      const next = appliedOptimistically ? latest : patch(latest);
      if (!appliedOptimistically) {
        queryClient.setQueryData<Settings>(["settings"], next);
      }
      const saved = await appApi.saveSettings(next);
      savedResult = saved;
      if (pendingSaveCount === 1) {
        queryClient.setQueryData<Settings>(["settings"], saved);
      }
    } catch (error) {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      throw error;
    } finally {
      pendingSaveCount -= 1;
    }
  };

  const task = saveChain.then(run, run);
  saveChain = task.then(
    () => undefined,
    () => undefined,
  );
  await task;
  return savedResult;
};

/** 设为隐藏的 Agent ID 集合（侧边栏、会话、项目、接力与启动菜单隐藏，用量仍保留） */
export const useHiddenAgents = (): ReadonlySet<string> => {
  const { data } = useSettingsQuery();
  return useMemo(
    () => new Set((data?.hiddenAgents ?? []).filter(Boolean)),
    [data?.hiddenAgents],
  );
};

export const useAgentVisibility = () => {
  const queryClient = useQueryClient();
  const { data: settings } = useSettingsQuery();
  const hiddenAgents = useHiddenAgents();

  const setAgentVisible = useCallback(
    async (agentId: AppId, visible: boolean) => {
      await enqueueSettingsSave(queryClient, (current) => {
        const list = (current.hiddenAgents ?? []).filter(
          (id) => id && id !== agentId,
        );
        return {
          ...current,
          hiddenAgents: visible ? list : [...list, agentId],
        };
      });
    },
    [queryClient],
  );

  const showAllAgents = useCallback(async () => {
    await enqueueSettingsSave(queryClient, (current) => ({
      ...current,
      hiddenAgents: [],
    }));
  }, [queryClient]);

  return {
    hiddenAgents,
    ready: Boolean(settings),
    setAgentVisible,
    showAllAgents,
  };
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
      await enqueueSettingsSave(queryClient, (current) => ({
        ...current,
        ...updates,
      }));
      return true;
    },
    [queryClient],
  );

  return { updateSettings, autoSaveSettings };
}
