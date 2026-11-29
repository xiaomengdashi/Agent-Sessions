import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { sessionsApi } from "@/lib/api";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";
import { ModelsDevPicker } from "./ModelsDevPicker";
import { normalizeModelId, useRefreshAfterPricingChange } from "./pricingUtils";

/** 要编辑的价格；新增时 previousId 为空 */
export interface PricingDraft {
  previousId?: string;
  modelId: string;
  displayName: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

const PRICE_FIELDS = ["input", "output", "cacheRead", "cacheWrite"] as const;
type PriceField = (typeof PRICE_FIELDS)[number];

export function PricingEditDialog({
  draft,
  onClose,
}: {
  draft: PricingDraft;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const refresh = useRefreshAfterPricingChange();
  const [modelId, setModelId] = useState(draft.modelId);
  const [displayName, setDisplayName] = useState(draft.displayName);
  const [prices, setPrices] = useState<Record<PriceField, string>>(() => ({
    input: String(draft.input),
    output: String(draft.output),
    cacheRead: String(draft.cacheRead),
    cacheWrite: String(draft.cacheWrite),
  }));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const labels: Record<PriceField, string> = {
    input: t("modelPricing.input", { defaultValue: "输入" }),
    output: t("modelPricing.output", { defaultValue: "输出" }),
    cacheRead: t("modelPricing.cacheRead", { defaultValue: "缓存命中" }),
    cacheWrite: t("modelPricing.cacheWrite", { defaultValue: "缓存写入" }),
  };
  const parsed = PRICE_FIELDS.map((field) => Number(prices[field]));
  const pricesValid = PRICE_FIELDS.every(
    (field, i) =>
      prices[field].trim() !== "" &&
      Number.isFinite(parsed[i]) &&
      parsed[i] >= 0,
  );
  const normalized = normalizeModelId(modelId);
  const canSave = normalized !== "" && pricesValid && !saving;

  const save = async () => {
    setSaving(true);
    try {
      await sessionsApi.savePricing(
        {
          modelId,
          displayName: displayName.trim() || null,
          input: parsed[0],
          output: parsed[1],
          cacheRead: parsed[2],
          cacheWrite: parsed[3],
        },
        draft.previousId,
      );
      refresh();
      toast.success(
        t("modelPricing.saved", {
          defaultValue: "价格已保存，费用会按新价格重算",
        }),
      );
      onClose();
    } catch (error) {
      toast.error(extractErrorMessage(error));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent zIndex="nested" className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle>
            {draft.previousId
              ? t("modelPricing.editTitle", { defaultValue: "编辑价格" })
              : t("modelPricing.addTitle", { defaultValue: "新增价格" })}
          </DialogTitle>
          <DialogDescription>
            {t("modelPricing.editHint", {
              defaultValue:
                "单位：美元 / 百万 Token。模型 ID 不区分大小写，会去掉 provider/ 前缀；也匹配以它开头的模型名。",
            })}
          </DialogDescription>
        </DialogHeader>
        <form
          id="pricing-edit-form"
          className="flex flex-col gap-3 px-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) void save();
          }}
        >
          <Button
            type="button"
            variant="neutral"
            size="compact"
            className="self-start"
            onClick={() => setPickerOpen(true)}
          >
            <Globe className="h-3.5 w-3.5" />
            {t("modelPricing.fillFromModelsDev", {
              defaultValue: "从 models.dev 填入",
            })}
          </Button>
          <Field label={t("modelPricing.modelId", { defaultValue: "模型 ID" })}>
            <Input
              value={modelId}
              onChange={(event) => setModelId(event.target.value)}
              placeholder="glm-5.1"
              autoFocus={!draft.modelId}
              className="font-mono"
            />
            {normalized && normalized !== modelId.trim() && (
              <span className="text-caption text-fg-3">
                {t("modelPricing.savedAs", {
                  defaultValue: "保存为 {{id}}",
                  id: normalized,
                })}
              </span>
            )}
          </Field>
          <Field
            label={t("modelPricing.displayName", {
              defaultValue: "显示名称（可选）",
            })}
          >
            <Input
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            {PRICE_FIELDS.map((field) => (
              <Field key={field} label={labels[field]}>
                <Input
                  type="number"
                  min="0"
                  step="0.0001"
                  value={prices[field]}
                  aria-invalid={
                    !(Number(prices[field]) >= 0) || prices[field].trim() === ""
                  }
                  onChange={(event) =>
                    setPrices((prev) => ({
                      ...prev,
                      [field]: event.target.value,
                    }))
                  }
                  autoFocus={Boolean(draft.modelId) && field === "input"}
                  className="tabular-nums"
                />
              </Field>
            ))}
          </div>
        </form>
        <DialogFooter>
          <Button
            variant="neutral"
            size="regular"
            onClick={onClose}
            disabled={saving}
          >
            {t("common.cancel", { defaultValue: "取消" })}
          </Button>
          <Button
            type="submit"
            form="pricing-edit-form"
            variant="solid"
            size="regular"
            disabled={!canSave}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("common.save", { defaultValue: "保存" })}
          </Button>
        </DialogFooter>
      </DialogContent>
      {pickerOpen && (
        <ModelsDevPicker
          open
          zIndex="alert"
          initialQuery={normalized}
          onClose={() => setPickerOpen(false)}
          onPick={(entry) => {
            if (!modelId.trim()) setModelId(entry.modelId);
            if (!displayName.trim()) setDisplayName(entry.name);
            setPrices({
              input: String(entry.input),
              output: String(entry.output),
              cacheRead: String(entry.cacheRead),
              cacheWrite: String(entry.cacheWrite),
            });
            setPickerOpen(false);
          }}
        />
      )}
    </Dialog>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-caption text-fg-2">{label}</span>
      {children}
    </label>
  );
}
