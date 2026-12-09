import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { insideWorkbench, wbHome } from "./paths.ts";
import { fingerprint, gitRoot, loadSession, saveSession, type SessionRecord } from "./session.ts";
import { loadTask, STATUS_LABEL, type Task } from "./task.ts";
import { nowIso } from "./time.ts";

export interface HookInput {
  session_id?: string;
  cwd?: string;
  source?: string;
  stop_hook_active?: boolean;
}

export type HookResult =
  | { kind: "allow"; context?: string; note?: string }
  | { kind: "block"; reason: string };

export const MAX_STOP_BLOCKS = 3;

function wbBin(): string {
  return join(wbHome(), "wb", "bin");
}

function projectOf(cwd: string): string | null {
  const root = gitRoot(cwd) ?? cwd;
  return insideWorkbench(root);
}

function describeTask(task: Task): string {
  const recent = task.log.slice(-3).map((e) => `  - ${e.at.slice(0, 16).replace("T", " ")} ${e.text}`);
  return [
    `このセッションはタスク ${task.id}「${task.title}」(${STATUS_LABEL[task.status]})の続きです。`,
    `目的: ${task.goal}`,
    `完了条件: ${task.done}`,
    "最近の進捗:",
    ...recent,
  ].join("\n");
}

function instructions(sessionId: string): string {
  return [
    "workbench のルール(フックで強制されます):",
    "- ファイルを変更する作業は、タスクに紐づける。新しい作業なら",
    `  wb task new --title "<短い題>" --goal "<目的>" --done "<完了条件>"`,
    "  既存のタスクの続きなら wb ls --all で ID を探して wb task link <ID>",
    '- 区切りごとに wb progress "<何をして、どこまで進んだか>" で進捗を書く。',
    "  判断を待つときは --status waiting、確認してほしいときは --status review を付ける。",
    "- タスクに紐づけずにファイルを変更したり、変更後に進捗を書かなかったりすると、作業を終えられない。",
    `(このセッションの ID: ${sessionId}。wb が見つからなければ ${wbBin()}/wb を使う)`,
  ].join("\n");
}

/** SessionStart: セッションを記録し、エージェントに渡す文脈を返す。 */
export function sessionStart(input: HookInput, envFile?: string): HookResult {
  const id = input.session_id;
  const cwd = input.cwd;
  if (!id || !cwd) return { kind: "allow" };
  const project = projectOf(cwd);
  if (project === null) return { kind: "allow" };

  const now = nowIso();
  const existing = loadSession(id);
  const root = gitRoot(cwd);
  const record: SessionRecord = existing
    ? { ...existing, lastActiveAt: now, stopBlocks: 0 }
    : {
        id,
        cwd,
        project,
        task: null,
        startedAt: now,
        lastActiveAt: now,
        startFingerprint: root ? fingerprint(root) : null,
        progressFingerprint: null,
        stopBlocks: 0,
      };
  saveSession(record);

  if (envFile) {
    appendFileSync(envFile, `export WB_SESSION_ID='${id}'\nexport PATH="${wbBin()}:$PATH"\n`);
  }

  const parts = [instructions(id)];
  if (record.task) {
    try {
      parts.unshift(describeTask(loadTask(record.task)));
    } catch {
      parts.push(`(紐づいていたタスク ${record.task} が読めませんでした)`);
    }
  }
  return { kind: "allow", context: parts.join("\n\n") };
}

/** Stop: タスク未登録・進捗未記入のまま作業を終えようとしたら止める。 */
export function stop(input: HookInput): HookResult {
  const id = input.session_id;
  const cwd = input.cwd;
  if (!id || !cwd) return { kind: "allow" };
  const project = projectOf(cwd);
  if (project === null) return { kind: "allow" };

  const now = nowIso();
  const root = gitRoot(cwd);
  const current = root ? fingerprint(root) : null;
  let record = loadSession(id);
  if (!record) {
    // SessionStart を通らなかったセッション。今の状態を起点にして、今回は止めない
    record = {
      id, cwd, project, task: null, startedAt: now, lastActiveAt: now,
      startFingerprint: current, progressFingerprint: null, stopBlocks: 0,
    };
    saveSession(record);
    return { kind: "allow" };
  }

  const allow = (note?: string): HookResult => {
    saveSession({ ...record, lastActiveAt: now, stopBlocks: 0 });
    return note ? { kind: "allow", note } : { kind: "allow" };
  };

  if (current === null || current === record.startFingerprint) return allow();

  let reason: string | null = null;
  if (!record.task) {
    reason =
      "ファイルを変更しましたが、このセッションはタスクに紐づいていません。\n" +
      `wb task new --title "..." --goal "..." --done "..." で登録するか、wb task link <ID> で既存のタスクに紐づけてください。`;
  } else if (current !== record.progressFingerprint) {
    reason =
      `タスク ${record.task} の進捗が、最後の変更のあとに書かれていません。\n` +
      'wb progress "<何をして、どこまで進んだか>" で書いてください(判断待ちなら --status waiting、確認してほしいなら --status review)。';
  }
  if (!reason) return allow();

  const blocks = record.stopBlocks + 1;
  if (blocks > MAX_STOP_BLOCKS) {
    return allow(`workbench: ${MAX_STOP_BLOCKS}回続けて止めたため、止めるのをやめました。記録が抜けています。`);
  }
  saveSession({ ...record, lastActiveAt: now, stopBlocks: blocks });
  return { kind: "block", reason: `workbench: ${reason}(${blocks}/${MAX_STOP_BLOCKS} 回目)` };
}
