import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SearchField } from "@/components/ui/search-field";
import { sessionsApi } from "@/lib/api";
import { useModelsDevQuery } from "@/lib/query";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { ModelsDevEntry } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";
import { formatUnitPrice, useRefreshAfterPricingChange } from "./pricingUtils";

const MAX_ROWS = 100;

const entryKey = (entry: ModelsDevEntry) =>
  `${entry.providerId}/${entry.modelId}`;

/**
 * 从 models.dev 选价格。import：勾选多个直接导入为自定义价格；
 * pick：点一个，把价格交给调用方（编辑表单里填入）。
 */
export function ModelsDevPicker({
  open,
  initialQuery = "",
  zIndex = "nested",
  onPick,
  onClose,
}: {
  open: boolean;
  initialQuery?: string;
  /** 从编辑对话框里打开时要叠在它上面 */
  zIndex?: "nested" | "alert";
  /** 传了就是 pick 模式 */
  onPick?: (entry: ModelsDevEntry) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const query = useModelsDevQuery(open);
  const refresh = useRefreshAfterPricingChange();
  const [search, setSearch] = useState(initialQuery);
  const [selected, setSelected] = useState<Map<string, ModelsDevEntry>>(
    new Map(),
  );
  const [importing, setImporting] = useState(false);

  const { rows, total } = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (query.data ?? []).filter((entry) => {
      if (words.length === 0) return true;
      const text =
        `${entry.modelId} ${entry.name} ${entry.providerName}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    return { rows: matches.slice(0, MAX_ROWS), total: matches.length };
  }, [query.data, search]);

  const toggle = (entry: ModelsDevEntry) =>
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(entryKey(entry))) next.delete(entryKey(entry));
      else next.set(entryKey(entry), entry);
      return next;
    });

  const importSelected = async () => {
    setImporting(true);
    try {
      const count = await sessionsApi.importPricing(
        [...selected.values()].map((entry) => ({
          modelId: entry.modelId,
          displayName: entry.name,
          input: entry.input,
          output: entry.output,
          cacheRead: entry.cacheRead,
          cacheWrite: entry.cacheWrite,
        })),
      );
      refresh();
      toast.success(
        t("modelPricing.imported", {
          defaultValue: "已导入 {{count}} 个模型的价格",
          count,
        }),
      );
      onClose();
    } catch (error) {
      toast.error(extractErrorMessage(error));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && !importing && onClose()}
    >
      <DialogContent zIndex={zIndex} className="max-w-[720px]">
        <DialogHeader>
          <DialogTitle>
            {t("modelPricing.modelsDevTitle", {
              defaultValue: "从 models.dev 选择价格",
            })}
          </DialogTitle>
          <DialogDescription>
            {onPick
              ? t("modelPricing.modelsDevPickHint", {
                  defaultValue: "点一个模型，把它的价格填进表单。",
                })
              : t("modelPricing.modelsDevImportHint", {
                  defaultValue:
                    "勾选要导入的模型，导入后作为自定义价格，同名的会覆盖。",
                })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-auto flex-col gap-2 px-6">
          <SearchField
            value={search}
            onValueChange={setSearch}
            clearLabel={t("common.clear", { defaultValue: "清除" })}
            placeholder={t("modelPricing.modelsDevSearch", {
              defaultValue: "搜索模型、名称或供应商，如 glm 5",
            })}
            autoFocus
            busy={query.isFetching}
          />
          <div className="h-[380px] overflow-y-auto rounded-panel border border-border">
            {query.isLoading ? (
              <div className="flex h-full items-center justify-center gap-2 text-caption text-fg-3">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("modelPricing.modelsDevLoading", {
                  defaultValue: "正在从 models.dev 获取…",
                })}
              </div>
            ) : query.error ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-caption text-fg-3">
                <span>{extractErrorMessage(query.error)}</span>
                <Button
                  variant="neutral"
                  size="compact"
                  onClick={() => void query.refetch()}
                >
                  {t("common.retry", { defaultValue: "重试" })}
                </Button>
              </div>
            ) : rows.length === 0 ? (
              <div className="flex h-full items-center justify-center text-caption text-fg-3">
                {t("modelPricing.modelsDevNoMatch", {
                  defaultValue: "没有匹配的模型",
                })}
              </div>
            ) : (
              <ul className="m-0 list-none divide-y divide-border p-0">
                {rows.map((entry) => {
                  const key = entryKey(entry);
                  const checked = selected.has(key);
                  return (
                    <li key={key}>
                      <label
                        className={cn(
                          "flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-subtle",
                          checked && "bg-subtle",
                        )}
                        onClick={
                          onPick
                            ? (event) => {
                                event.preventDefault();
                                onPick(entry);
                              }
                            : undefined
                        }
                      >
                        {!onPick && (
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggle(entry)}
                          />
                        )}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex min-w-0 items-baseline gap-2">
                            <span className="truncate text-body text-fg-1">
                              {entry.name}
                            </span>
                            <span className="truncate font-mono text-caption text-fg-3">
                              {entry.modelId}
                            </span>
                          </span>
                          <span className="truncate text-caption text-fg-3">
                            {entry.providerName}
                            {entry.releaseDate && ` · ${entry.releaseDate}`}
                          </span>
                        </span>
                        <span className="shrink-0 text-right text-caption tabular-nums text-fg-2">
                          {formatUnitPrice(entry.input)} /{" "}
                          {formatUnitPrice(entry.output)}
                          <span className="block text-fg-3">
                            {t("modelPricing.cacheShort", {
                              defaultValue: "缓存 {{read}} / {{write}}",
                              read: formatUnitPrice(entry.cacheRead),
                              write: formatUnitPrice(entry.cacheWrite),
                            })}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <span className="text-caption text-fg-3">
            {total > MAX_ROWS
              ? t("modelPricing.modelsDevMore", {
                  defaultValue:
                    "共 {{total}} 个匹配，只显示前 {{shown}} 个，输入更多关键词缩小范围。价格单位：美元 / 百万 Token（输入 / 输出）",
                  total,
                  shown: MAX_ROWS,
                })
              : t("modelPricing.unitHint", {
                  defaultValue: "价格单位：美元 / 百万 Token（输入 / 输出）",
                })}
          </span>
        </div>
        <DialogFooter>
          <Button
            variant="neutral"
            size="regular"
            onClick={onClose}
            disabled={importing}
          >
            {t("common.cancel", { defaultValue: "取消" })}
          </Button>
          {!onPick && (
            <Button
              variant="solid"
              size="regular"
              disabled={selected.size === 0 || importing}
              onClick={() => void importSelected()}
            >
              {importing && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("modelPricing.importCount", {
                defaultValue: "导入 {{count}} 个",
                count: selected.size,
              })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
