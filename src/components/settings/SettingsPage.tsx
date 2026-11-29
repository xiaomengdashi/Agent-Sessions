import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Settings as SettingsIcon } from "lucide-react";
import { PricingDialog } from "@/components/usage/pricing/PricingDialog";
import { useUnpricedModels } from "@/components/usage/pricing/pricingUtils";
import { Button } from "@/components/ui/button";
import { usePricingQuery } from "@/lib/query";
import { AppPageHeader } from "@/components/shell/AppPageHeader";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useTheme, type Theme } from "@/components/theme-provider";
import { setLanguage } from "@/i18n";
import { sessionsApi, type AppSettings } from "@/lib/api";
import { isLinux, isMac, isWindows } from "@/lib/platform";
import {
  AUTO_REFRESH_INTERVALS_SECS,
  DEFAULT_AUTO_REFRESH_SECS,
  useSettings,
  useSettingsQuery,
} from "@/lib/query/settings";
import { toast } from "@/lib/toast";
import { extractErrorMessage } from "@/utils/errorUtils";

const TERMINALS: { value: string; label: string }[] = isMac()
  ? [
      { value: "terminal", label: "Terminal" },
      { value: "iterm", label: "iTerm2" },
      { value: "ghostty", label: "Ghostty" },
      { value: "kitty", label: "kitty" },
      { value: "wezterm", label: "WezTerm" },
      { value: "alacritty", label: "Alacritty" },
      { value: "warp", label: "Warp" },
      { value: "kaku", label: "Kaku" },
      { value: "otty", label: "Otty" },
    ]
  : isWindows()
    ? [
        { value: "terminal", label: "自动（Windows Terminal 优先）" },
        { value: "wt", label: "Windows Terminal" },
        { value: "powershell", label: "PowerShell" },
        { value: "cmd", label: "cmd" },
      ]
    : isLinux()
      ? [
          { value: "terminal", label: "自动检测" },
          { value: "gnome-terminal", label: "GNOME Terminal" },
          { value: "konsole", label: "Konsole" },
          { value: "kitty", label: "kitty" },
          { value: "alacritty", label: "Alacritty" },
          { value: "wezterm", label: "WezTerm" },
          { value: "ghostty", label: "Ghostty" },
          { value: "xterm", label: "xterm" },
        ]
      : [];

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const { data: settings } = useSettingsQuery();
  const { updateSettings, autoSaveSettings } = useSettings();
  const [pricingOpen, setPricingOpen] = useState(false);
  const pricing = usePricingQuery();
  const unpriced = useUnpricedModels();
  const customCount = (pricing.data ?? []).filter((row) => row.source !== "builtin").length;

  const save = async (updates: Partial<AppSettings>) => {
    updateSettings(updates);
    try {
      await autoSaveSettings(updates);
    } catch (error) {
      toast.error(extractErrorMessage(error));
    }
  };

  const autoRefreshEnabled = settings?.autoRefreshEnabled !== false;
  const autoRefreshSecs = AUTO_REFRESH_INTERVALS_SECS.includes(
    settings?.autoRefreshIntervalSecs as (typeof AUTO_REFRESH_INTERVALS_SECS)[number],
  )
    ? settings!.autoRefreshIntervalSecs!
    : DEFAULT_AUTO_REFRESH_SECS;

  const toggleContentSearch = async (enabled: boolean) => {
    await save({ sessionContentSearchEnabled: enabled });
    if (!enabled) await sessionsApi.clearContentIndex().catch(() => undefined);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppPageHeader
        icon={<SettingsIcon className="h-5 w-5" strokeWidth={1.5} />}
        title={t("app.settings", { defaultValue: "设置" })}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex max-w-[640px] flex-col gap-6">
          <Section title={t("app.appearance", { defaultValue: "外观" })}>
            <Row label={t("app.theme", { defaultValue: "主题" })}>
              <SegmentedControl<Theme>
                aria-label={t("app.theme", { defaultValue: "主题" })}
                value={theme}
                onValueChange={setTheme}
                className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
                items={[
                  { value: "system", label: t("app.themeSystem", { defaultValue: "跟随系统" }) },
                  { value: "light", label: t("app.themeLight", { defaultValue: "浅色" }) },
                  { value: "dark", label: t("app.themeDark", { defaultValue: "深色" }) },
                ]}
              />
            </Row>
            <Row label={t("app.language", { defaultValue: "语言" })}>
              <SegmentedControl<"zh" | "en">
                aria-label={t("app.language", { defaultValue: "语言" })}
                value={i18n.language.startsWith("zh") ? "zh" : "en"}
                onValueChange={setLanguage}
                className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
                items={[
                  { value: "zh", label: "简体中文" },
                  { value: "en", label: "English" },
                ]}
              />
            </Row>
          </Section>

          <Section title={t("app.resumeSection", { defaultValue: "恢复会话" })}>
            <Row
              label={t("app.resumeTarget", { defaultValue: "点「恢复」时" })}
              hint={t("app.resumeTargetHint", {
                defaultValue: "内置终端在本应用的「终端」页新开标签；外部终端使用下面选的终端程序。",
              })}
            >
              <SegmentedControl<"builtin" | "external">
                aria-label={t("app.resumeTarget", { defaultValue: "点「恢复」时" })}
                value={settings?.resumeTarget === "external" ? "external" : "builtin"}
                onValueChange={(value) => void save({ resumeTarget: value })}
                className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
                items={[
                  { value: "builtin", label: t("app.builtinTerminal", { defaultValue: "内置终端" }) },
                  { value: "external", label: t("app.externalTerminal", { defaultValue: "外部终端" }) },
                ]}
              />
            </Row>
            <Row label={t("app.preferredTerminal", { defaultValue: "外部终端" })}>
              <select
                value={settings?.preferredTerminal || "terminal"}
                onChange={(event) =>
                  void save({ preferredTerminal: event.target.value })
                }
                className="h-control min-w-[200px] rounded-control border border-border-strong bg-surface px-2.5 text-body text-fg-1"
              >
                {TERMINALS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Row>
          </Section>

          <Section title={t("app.refreshSection", { defaultValue: "自动刷新" })}>
            <Row
              label={t("app.autoRefresh", { defaultValue: "自动刷新会话" })}
              hint={t("app.autoRefreshHint", {
                defaultValue: "定时重新扫描会话列表，正在阅读的会话也会跟着更新",
              })}
            >
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--action-bg)]"
                checked={autoRefreshEnabled}
                onChange={(event) =>
                  void save({ autoRefreshEnabled: event.target.checked })
                }
              />
            </Row>
            {autoRefreshEnabled && (
              <Row label={t("app.autoRefreshInterval", { defaultValue: "刷新间隔" })}>
                <SegmentedControl<string>
                  aria-label={t("app.autoRefreshInterval", { defaultValue: "刷新间隔" })}
                  value={String(autoRefreshSecs)}
                  onValueChange={(value) =>
                    void save({ autoRefreshIntervalSecs: Number(value) })
                  }
                  className="h-8 rounded-[8px] [&>button]:rounded-[5px] [&>button]:px-3"
                  items={AUTO_REFRESH_INTERVALS_SECS.map((secs) => ({
                    value: String(secs),
                    label:
                      secs < 60
                        ? t("app.seconds", { defaultValue: "{{count}} 秒", count: secs })
                        : t("app.minutes", { defaultValue: "{{count}} 分钟", count: secs / 60 }),
                  }))}
                />
              </Row>
            )}
          </Section>

          <Section title={t("app.usageSection", { defaultValue: "用量" })}>
            <Row
              label={t("modelPricing.title", { defaultValue: "模型价格" })}
              hint={[
                t("modelPricing.summary", {
                  defaultValue: "共 {{total}} 个模型，自定义 {{custom}} 个",
                  total: pricing.data?.length ?? 0,
                  custom: customCount,
                }),
                unpriced.models.length > 0 &&
                  t("modelPricing.summaryUnpriced", {
                    defaultValue: "{{count}} 个模型未定价",
                    count: unpriced.models.length,
                  }),
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <Button variant="neutral" size="compact" onClick={() => setPricingOpen(true)}>
                {t("modelPricing.manage", { defaultValue: "管理价格" })}
              </Button>
            </Row>
          </Section>

          <Section title={t("app.searchSection", { defaultValue: "搜索" })}>
            <Row
              label={t("sessionManager.contentSearchToggle", { defaultValue: "搜索消息正文" })}
              hint={t("sessionManager.emptySearchEnableContentHint", {
                defaultValue: "开启后会在本地为消息正文建立索引",
              })}
            >
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--action-bg)]"
                checked={settings?.sessionContentSearchEnabled ?? false}
                onChange={(event) => void toggleContentSearch(event.target.checked)}
              />
            </Row>
          </Section>

          <p className="m-0 text-caption text-fg-3">
            {t("app.about", {
              defaultValue:
                "数据只在本机读取，不会上传。设置和正文索引保存在 ~/.agent-sessions。",
            })}
          </p>
        </div>
      </div>
      <PricingDialog open={pricingOpen} onClose={() => setPricingOpen(false)} />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="m-0 text-section text-fg-1">{title}</h2>
      <div className="flex flex-col divide-y divide-border rounded-panel border border-border bg-surface">
        {children}
      </div>
    </section>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-body text-fg-1">{label}</span>
        {hint && <span className="text-caption text-fg-3">{hint}</span>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
