import { addProgress, WbError, type LogEntry, type Task } from "./task.ts";

/** 画面からモックアップなどに付けたコメント。進捗の記録に残し、次の自走の開始時に実働エージェントへ渡す。 */
export const COMMENT_PREFIX = "あなた: [コメント] ";

export interface CommentInput {
  /** どの画面か(mockup/ からの相対パス)。分からなければ空 */
  file: string;
  /** 指した場所の説明。指していなければ空 */
  target: string;
  text: string;
}

const flat = (value: string) => value.replace(/\s+/g, " ").trim();

export function addComment(task: Task, input: CommentInput): Task {
  const text = flat(input.text);
  if (!text) throw new WbError("コメントを書いてください。");
  const where = [flat(input.file), flat(input.target)].filter(Boolean).join(" の ");
  return addProgress(task, { text: `${COMMENT_PREFIX}${where ? `${where}: ` : ""}${text}`, session: null });
}

/** seen 番目より後に付いたコメント(seen が無ければすべて)。 */
export function commentsSince(task: Task, seen: number | undefined): LogEntry[] {
  return task.log.slice(seen ?? 0).filter((e) => e.session === null && e.text.startsWith(COMMENT_PREFIX));
}

export function commentLines(entries: readonly LogEntry[]): string[] {
  return entries.map((e) => `- ${e.text.slice(COMMENT_PREFIX.length)}`);
}
