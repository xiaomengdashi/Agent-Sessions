import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

export type MissingProjectChoice = "recreate" | "home";

/** 恢复原会话，还是把会话交给另一个 Agent 接着做 */
export type LaunchPurpose = "resume" | "handoff";

interface MissingProjectDialogProps {
  /** 不存在的项目目录；为 null 时不显示 */
  projectDir: string | null;
  purpose: LaunchPurpose;
  onChoose: (choice: MissingProjectChoice) => void;
  onCancel: () => void;
}

/** 启动 Agent 前发现项目目录已不存在：让用户选择重建目录，还是在主目录里启动 */
export function MissingProjectDialog({
  projectDir,
  purpose,
  onChoose,
  onCancel,
}: MissingProjectDialogProps) {
  const { t } = useTranslation();
  const resume = purpose === "resume";
  return (
    <Dialog
      open={projectDir !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      {projectDir !== null && (
        <DialogContent
          role="alertdialog"
          zIndex="alert"
          className="max-w-[480px] gap-4 rounded-dialog border-border bg-surface p-6 shadow-v7-lg sm:rounded-dialog"
        >
          <div className="flex flex-col gap-1.5">
            <DialogTitle className="text-title text-fg-1">
              {t("app.projectMissingTitle", { defaultValue: "项目目录已不存在" })}
            </DialogTitle>
            <DialogDescription className="text-body text-fg-2">
              {resume
                ? t("app.projectMissingBody", {
                    defaultValue:
                      "这个会话的工作目录可能被移动或删除了。Claude Code 等 Agent 按原目录查找会话，重建目录后才能恢复；在主目录恢复可能找不到会话。",
                  })
                : t("app.projectMissingHandoffBody", {
                    defaultValue:
                      "这个会话的工作目录可能被移动或删除了。接手的 Agent 需要一个工作目录：可以重建原目录（空目录），也可以先在主目录里启动。",
                  })}
            </DialogDescription>
          </div>
          <code className="rounded-panel bg-subtle px-3 py-2 font-mono text-caption text-fg-1 [overflow-wrap:anywhere]">
            {projectDir}
          </code>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button variant="neutral" size="regular" onClick={onCancel}>
              {t("common.cancel", { defaultValue: "取消" })}
            </Button>
            <Button variant="neutral" size="regular" onClick={() => onChoose("home")}>
              {resume
                ? t("app.resumeInHome", { defaultValue: "在主目录恢复" })
                : t("app.launchInHome", { defaultValue: "在主目录启动" })}
            </Button>
            <Button
              variant="solid"
              size="regular"
              autoFocus
              onClick={() => onChoose("recreate")}
            >
              {resume
                ? t("app.recreateAndResume", { defaultValue: "重建目录并恢复" })
                : t("app.recreateAndLaunch", { defaultValue: "重建目录并启动" })}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
