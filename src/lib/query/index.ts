import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { appApi, sessionsApi, type AgentInfo } from "@/lib/api";
import type { DeleteSessionOptions } from "@/lib/api/sessions";
import { sessionKeys } from "@/lib/query/sessions";
import { toast } from "@/lib/toast";
import type {
  ModelsDevEntry,
  PricingRow,
  SessionMeta,
  SessionUsage,
} from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";

import { useAutoRefreshInterval } from "./settings";

export {
  useAgentVisibility,
  useHiddenAgents,
  useSettingsQuery,
} from "./settings";

export const useSessionsQuery = () => {
  const refetchInterval = useAutoRefreshInterval();
  return useQuery<SessionMeta[]>({
    queryKey: ["sessions"],
    queryFn: async () => sessionsApi.list(),
    staleTime: 30 * 1000,
    refetchInterval,
  });
};

export const useUsageStatsQuery = (enabled = true) => {
  const refetchInterval = useAutoRefreshInterval();
  return useQuery<SessionUsage[]>({
    queryKey: ["usageStats"],
    queryFn: () => sessionsApi.usageStats(),
    staleTime: 60 * 1000,
    refetchInterval,
    enabled,
  });
};

export const usePricingQuery = () =>
  useQuery<PricingRow[]>({
    queryKey: ["modelPricing"],
    queryFn: () => sessionsApi.listPricing(),
    staleTime: Infinity,
  });

export const useModelsDevQuery = (enabled: boolean) =>
  useQuery<ModelsDevEntry[]>({
    queryKey: ["modelsDev"],
    queryFn: () => sessionsApi.modelsDev(),
    staleTime: 60 * 60 * 1000,
    retry: false,
    enabled,
  });

export const useAgentsQuery = () =>
  useQuery<AgentInfo[]>({
    queryKey: ["agents"],
    queryFn: () => appApi.listAgents(),
    staleTime: 5 * 60 * 1000,
  });

export const useDeleteSessionMutation = () => {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  return useMutation({
    mutationFn: async (input: DeleteSessionOptions) => {
      await sessionsApi.delete(input);
      return input;
    },
    onSuccess: async (input) => {
      const deleted = queryClient
        .getQueryData<SessionMeta[]>(["sessions"])
        ?.find(
          (session) =>
            session.providerId === input.providerId &&
            session.sessionId === input.sessionId &&
            session.sourcePath === input.sourcePath,
        );
      const deletedTitle = deleted?.title?.trim() || deleted?.summary?.trim();
      queryClient.setQueryData<SessionMeta[]>(["sessions"], (current) =>
        (current ?? []).filter(
          (session) =>
            !(
              session.providerId === input.providerId &&
              session.sessionId === input.sessionId &&
              session.sourcePath === input.sourcePath
            ),
        ),
      );
      queryClient.removeQueries({
        queryKey: sessionKeys.messages(input.providerId, input.sourcePath),
      });
      queryClient.removeQueries({
        queryKey: sessionKeys.transcript(input.providerId, input.sourcePath),
      });

      await queryClient.invalidateQueries({ queryKey: ["sessions"] });

      toast.success(
        deletedTitle
          ? t("sessionManager.sessionDeletedNamed", { title: deletedTitle })
          : t("sessionManager.sessionDeleted", {
              defaultValue: "会话已删除",
            }),
      );
    },
    onError: (error: Error) => {
      const detail = extractErrorMessage(error) || t("common.unknown");
      toast.error(
        t("sessionManager.deleteFailed", {
          defaultValue: "删除会话失败: {{error}}",
          error: detail,
        }),
      );
    },
  });
};
