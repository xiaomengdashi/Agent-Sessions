import type { SessionMeta } from "@/types";
import { formatMessageTime } from "../utils";
import { turnToMarkdown, type MarkdownExportOptions } from "./exportMarkdown";
import type { SessionTurn } from "./turns";

/** 交接文档里对话记录的字符上限：太长的会话只带最近几轮，接手的 Agent 读得完 */
const MAX_TRANSCRIPT_CHARS = 120_000;
const QUESTION_PREVIEW_CHARS = 300;

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/**
 * 跨 Agent 接力的交接文档：写给接手的 Agent 看——会话来源、给它的说明、
 * 用户提过的全部需求，以及尽量多的最近几轮完整过程（步骤、最终回复）。
 */
export function buildHandoffDocument(options: {
  session: SessionMeta;
  title: string;
  appName: string;
  turns: SessionTurn[];
  exportOptions: MarkdownExportOptions;
}): string {
  const { session, title, appName, turns, exportOptions } = options;

  const questions = turns
    .map((turn) => turn.question?.text?.trim())
    .filter((text): text is string => Boolean(text))
    .map((text, index) => `${index + 1}. ${oneLine(text, QUESTION_PREVIEW_CHARS)}`);

  const recent: string[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = turnToMarkdown(turns[i], exportOptions);
    if (!text) continue;
    if (recent.length > 0 && used + text.length > MAX_TRANSCRIPT_CHARS) break;
    recent.unshift(text);
    used += text.length;
  }
  const omitted = turns.length - recent.length;

  const lines = [
    `# 交接说明：${title}`,
    "",
    `- 来源：${appName} 的会话 \`${session.sessionId}\``,
    session.projectDir ? `- 项目目录：\`${session.projectDir}\`` : "",
    session.lastActiveAt ? `- 最后活动：${formatMessageTime(session.lastActiveAt)}` : "",
    `- 生成时间：${formatMessageTime(Date.now())}`,
    "",
    "## 给接手 Agent 的说明",
    "",
    `你在接手 ${appName} 没有做完的工作。请先通读下面的记录，弄清用户的目标、已经完成了哪些修改、停在了哪一步；` +
      "动手前先查看代码现状，确认记录里的修改是否已经生效，不要重复已完成的工作。" +
      "然后简要告诉用户你的理解和接下来的计划，再继续完成剩下的任务。",
    "",
    "## 用户提过的需求（按时间顺序）",
    "",
    questions.length ? questions.join("\n") : "（记录里没有用户提问）",
    "",
    omitted > 0
      ? `## 对话记录（最近 ${recent.length} 轮，更早的 ${omitted} 轮已省略）`
      : "## 对话记录",
    "",
    recent.join("\n\n---\n\n"),
    "",
  ];
  return lines.filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n");
}

/** 交接文档的文件名：来源 Agent + 会话 id，只保留安全字符 */
export const handoffFileName = (session: SessionMeta) =>
  `${session.providerId}-${session.sessionId}`
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 150) || "handoff";
