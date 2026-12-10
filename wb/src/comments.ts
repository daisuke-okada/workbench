import { addProgress, WbError, type LogEntry, type Task } from "./task.ts";

/**
 * 画面からのコメント(モックアップへ)と指示(自走中のタスクへ)。進捗の記録に残し、
 * 次に実働エージェントへ話しかけるとき(再開・差し戻し)にまとめて渡す。
 */
export const COMMENT_PREFIX = "あなた: [コメント] ";
export const NOTE_PREFIX = "あなた: [指示] ";
const PREFIXES = [COMMENT_PREFIX, NOTE_PREFIX];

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

export function addNote(task: Task, text: string): Task {
  const flatText = flat(text);
  if (!flatText) throw new WbError("指示を書いてください。");
  return addProgress(task, { text: `${NOTE_PREFIX}${flatText}`, session: null });
}

/** seen 番目より後に付いたコメントと指示(seen が無ければすべて)。 */
export function commentsSince(task: Task, seen: number | undefined): LogEntry[] {
  return task.log.slice(seen ?? 0).filter((e) => e.session === null && PREFIXES.some((p) => e.text.startsWith(p)));
}

export function commentLines(entries: readonly LogEntry[]): string[] {
  return entries.map((e) => `- ${e.text.replace(/^あなた: /, "")}`);
}
