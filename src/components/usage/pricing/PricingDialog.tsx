import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HoverTip } from "@/components/ui/hover-tip";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { sessionsApi } from "@/lib/api";
import { usePricingQuery } from "@/lib/query";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import type { PricingRow } from "@/types";
import { extractErrorMessage } from "@/utils/errorUtils";
import { fmtInt } from "../format";
import { ModelsDevPicker } from "./ModelsDevPicker";
import { PricingEditDialog, type PricingDraft } from "./PricingEditDialog";
import {
  formatUnitPrice,
  normalizeModelId,
  useRefreshAfterPricingChange,
  useUnpricedModels,
} from "./pricingUtils";

type Filter = "all" | "mine";

const EMPTY_DRAFT: PricingDraft = {
  modelId: "",
  displayName: "",
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};

/**
 * 模型价格管理（参考 cc-switch 的定价页）：未定价的模型、搜索、
 * 新增 / 编辑 / 删除自定义价格、改过的内置价格恢复默认、从 models.dev 导入。
 */
export function PricingDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage || i18n.language;
  const pricing = usePricingQuery();
  const unpriced = useUnpricedModels();
  const refresh = useRefreshAfterPricingChange();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState<PricingDraft | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const rows = pricing.data ?? [];
  // 刚补上价格的模型在用量重算完之前就先不列出来
  const unpricedModels = useMemo(() => {
    const priced = new Set(rows.map((row) => row.modelId));
    return unpriced.models.filter(
      ({ model }) => !priced.has(normalizeModelId(model)),
    );
  }, [rows, unpriced.models]);
  const mineCount = rows.filter((row) => row.source !== "builtin").length;
  const visible = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((row) => {
      if (filter === "mine" && row.source === "builtin") return false;
      const text = `${row.modelId} ${row.displayName ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [rows, search, filter]);

  const edit = (row: PricingRow) =>
    setDraft({
      previousId: row.modelId,
      modelId: row.modelId,
      displayName: row.displayName ?? "",
      input: row.input,
      output: row.output,
      cacheRead: row.cacheRead,
      cacheWrite: row.cacheWrite,
    });

  const remove = async (row: PricingRow) => {
    try {
      await sessionsApi.deletePricing(row.modelId);
      refresh();
      toast.success(
        row.source === "modified"
          ? t("modelPricing.restored", {
              defaultValue: "{{id}} 已恢复默认价格",
              id: row.modelId,
            })
          : t("modelPricing.deleted", {
              defaultValue: "已删除 {{id}}",
              id: row.modelId,
            }),
        {
          action: {
            label: t("common.undo", { defaultValue: "撤销" }),
            onClick: () =>
              void sessionsApi
                .savePricing({
                  modelId: row.modelId,
                  displayName: row.displayName ?? null,
                  input: row.input,
                  output: row.output,
                  cacheRead: row.cacheRead,
                  cacheWrite: row.cacheWrite,
                })
                .then(refresh),
          },
        },
      );
    } catch (error) {
      toast.error(extractErrorMessage(error));
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
        <DialogContent className="h-[82vh] max-w-[860px]">
          <DialogHeader>
            <DialogTitle>
              {t("modelPricing.title", { defaultValue: "模型价格" })}
            </DialogTitle>
            <DialogDescription>
              {t("modelPricing.description", {
                defaultValue:
                  "会话没记录费用时，按这里的价格估算（美元 / 百万 Token）。自定义价格优先于内置价格，保存后费用立即重算。",
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="flex min-h-0 flex-auto flex-col gap-3 px-6">
            {(unpricedModels.length > 0 || unpriced.unnamed > 0) && (
              <section className="flex flex-col gap-2 rounded-panel border border-border bg-subtle px-3 py-2.5">
                <span className="text-caption font-medium text-fg-2">
                  {t("modelPricing.unpricedTitle", {
                    defaultValue: "这些模型还没有价格，费用没算进用量",
                  })}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {unpricedModels.map(({ model, requests }) => (
                    <button
                      key={model}
                      type="button"
                      title={model}
                      onClick={() =>
                        setDraft({
                          ...EMPTY_DRAFT,
                          modelId: normalizeModelId(model),
                        })
                      }
                      className="inline-flex max-w-full items-center gap-1.5 rounded-control border border-border-strong bg-surface px-2 py-1 text-caption text-fg-1 hover:bg-sidebar"
                    >
                      <Plus className="h-3 w-3 shrink-0 text-fg-3" />
                      <span className="truncate font-mono">
                        {normalizeModelId(model)}
                      </span>
                      <span className="shrink-0 tabular-nums text-fg-3">
                        {t("modelPricing.requests", {
                          defaultValue: "{{count}} 次",
                          count: requests,
                          formatted: fmtInt(requests, locale),
                        })}
                      </span>
                    </button>
                  ))}
                </div>
                {unpriced.unnamed > 0 && (
                  <span className="text-caption text-fg-3">
                    {t("modelPricing.unnamed", {
                      defaultValue:
                        "另有 {{count}} 次回复会话里没记录模型名，无法按价格估算。",
                      count: unpriced.unnamed,
                    })}
                  </span>
                )}
              </section>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl<Filter>
                aria-label={t("modelPricing.filter", { defaultValue: "筛选" })}
                value={filter}
                onValueChange={setFilter}
                className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
                items={[
                  {
                    value: "all",
                    label: t("modelPricing.filterAll", {
                      defaultValue: "全部 {{count}}",
                      count: rows.length,
                    }),
                  },
                  {
                    value: "mine",
                    label: t("modelPricing.filterMine", {
                      defaultValue: "自定义 {{count}}",
                      count: mineCount,
                    }),
                  },
                ]}
              />
              <div className="flex-1" />
              <SearchField
                value={search}
                onValueChange={setSearch}
                clearLabel={t("common.clear", { defaultValue: "清除" })}
                placeholder={t("modelPricing.search", {
                  defaultValue: "搜索模型",
                })}
                containerClassName="w-56"
              />
              <Button
                variant="neutral"
                size="compact"
                onClick={() => setImportOpen(true)}
              >
                <Globe className="h-3.5 w-3.5" />
                {t("modelPricing.importFromModelsDev", {
                  defaultValue: "从 models.dev 导入",
                })}
              </Button>
              <Button
                variant="neutral"
                size="compact"
                onClick={() =>
                  setDraft({ ...EMPTY_DRAFT, modelId: search.trim() })
                }
              >
                <Plus className="h-3.5 w-3.5" />
                {t("modelPricing.add", { defaultValue: "新增" })}
              </Button>
            </div>

            <div className="min-h-0 flex-auto overflow-y-auto rounded-panel border border-border">
              <table className="w-full table-fixed border-collapse text-body">
                <thead className="sticky top-0 z-[1] bg-surface">
                  <tr className="h-9 border-b border-border text-caption text-fg-3">
                    <th className="w-[38%] px-3 text-left font-medium">
                      {t("modelPricing.model", { defaultValue: "模型" })}
                    </th>
                    <th className="px-2 text-right font-medium">
                      {t("modelPricing.input", { defaultValue: "输入" })}
                    </th>
                    <th className="px-2 text-right font-medium">
                      {t("modelPricing.output", { defaultValue: "输出" })}
                    </th>
                    <th className="px-2 text-right font-medium">
                      {t("modelPricing.cacheRead", {
                        defaultValue: "缓存命中",
                      })}
                    </th>
                    <th className="px-2 text-right font-medium">
                      {t("modelPricing.cacheWrite", {
                        defaultValue: "缓存写入",
                      })}
                    </th>
                    <th className="w-[76px]" />
                  </tr>
                </thead>
                <tbody>
                  {visible.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-3 py-10 text-center text-caption text-fg-3"
                      >
                        <div className="flex flex-col items-center gap-2">
                          {pricing.isLoading
                            ? t("common.loading", { defaultValue: "加载中…" })
                            : filter === "mine" && !search.trim()
                              ? t("modelPricing.noCustom", {
                                  defaultValue: "还没有自定义价格",
                                })
                              : t("modelPricing.noMatch", {
                                  defaultValue: "没有匹配「{{query}}」的模型",
                                  query: search.trim(),
                                })}
                          {search.trim() && (
                            <Button
                              variant="neutral"
                              size="compact"
                              onClick={() =>
                                setDraft({
                                  ...EMPTY_DRAFT,
                                  modelId: search.trim(),
                                })
                              }
                            >
                              <Plus className="h-3.5 w-3.5" />
                              {t("modelPricing.addForQuery", {
                                defaultValue: "为「{{query}}」新增价格",
                                query: search.trim(),
                              })}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : (
                    visible.map((row) => (
                      <PriceRow
                        key={row.modelId}
                        row={row}
                        onEdit={() => edit(row)}
                        onRemove={() => void remove(row)}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <DialogFooter>
            <span className="me-auto text-caption text-fg-3">
              {t("modelPricing.source", {
                defaultValue:
                  "内置价格来自 cc-switch；自定义价格保存在 ~/.agent-sessions/model-pricing.json",
              })}
            </span>
            <Button variant="neutral" size="regular" onClick={onClose}>
              {t("common.close", { defaultValue: "关闭" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {draft && (
        <PricingEditDialog draft={draft} onClose={() => setDraft(null)} />
      )}
      {importOpen && (
        <ModelsDevPicker open onClose={() => setImportOpen(false)} />
      )}
    </>
  );
}

function PriceRow({
  row,
  onEdit,
  onRemove,
}: {
  row: PricingRow;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const prices = [row.input, row.output, row.cacheRead, row.cacheWrite];
  return (
    <tr className="group h-10 border-b border-border last:border-b-0 hover:bg-subtle">
      <td className="min-w-0 px-3">
        <span className="flex min-w-0 items-center gap-2">
          {row.displayName && (
            <span className="truncate text-fg-1">{row.displayName}</span>
          )}
          <span
            className={cn(
              "truncate font-mono text-caption",
              row.displayName ? "text-fg-3" : "text-fg-1",
            )}
            title={row.modelId}
          >
            {row.modelId}
          </span>
          {row.source !== "builtin" && (
            <span
              className={cn(
                "shrink-0 rounded-[4px] px-1.5 text-badge leading-5",
                row.source === "custom"
                  ? "bg-action-soft text-action-text"
                  : "bg-subtle text-fg-2 group-hover:bg-surface",
              )}
            >
              {row.source === "custom"
                ? t("modelPricing.badgeCustom", { defaultValue: "自定义" })
                : t("modelPricing.badgeModified", { defaultValue: "已修改" })}
            </span>
          )}
        </span>
      </td>
      {prices.map((price, i) => (
        <td
          key={i}
          className="px-2 text-right tabular-nums text-fg-2"
          title={
            row.builtin && row.builtin[i] !== price
              ? t("modelPricing.builtinWas", {
                  defaultValue: "内置价格 {{price}}",
                  price: formatUnitPrice(row.builtin[i]),
                })
              : undefined
          }
        >
          {formatUnitPrice(price)}
        </td>
      ))}
      <td className="whitespace-nowrap pe-1.5 text-end">
        <HoverTip content={t("common.edit", { defaultValue: "编辑" })}>
          <Button
            variant="quiet"
            size="icon-compact"
            aria-label={t("common.edit", { defaultValue: "编辑" })}
            onClick={onEdit}
          >
            <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
          </Button>
        </HoverTip>
        {row.source === "modified" && (
          <HoverTip
            content={t("modelPricing.restore", { defaultValue: "恢复默认" })}
          >
            <Button
              variant="quiet"
              size="icon-compact"
              aria-label={t("modelPricing.restore", {
                defaultValue: "恢复默认",
              })}
              onClick={onRemove}
            >
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
            </Button>
          </HoverTip>
        )}
        {row.source === "custom" && (
          <HoverTip content={t("common.delete", { defaultValue: "删除" })}>
            <Button
              variant="quiet"
              size="icon-compact"
              aria-label={t("common.delete", { defaultValue: "删除" })}
              className="hover:text-danger-text"
              onClick={onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            </Button>
          </HoverTip>
        )}
      </td>
    </tr>
  );
}
