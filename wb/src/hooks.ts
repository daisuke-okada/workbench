import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blockMessage, needsYou } from "./guard.ts";
import { insideWorkbench } from "./paths.ts";
import { fingerprint, gitRoot, loadSession, roleOf, saveSession, type SessionRecord } from "./session.ts";
import { loadTask, STATUS_LABEL, type Task } from "./task.ts";
import { nowIso } from "./time.ts";

export interface HookInput {
  session_id?: string;
  cwd?: string;
  source?: string;
  stop_hook_active?: boolean;
  tool_name?: string;
  tool_input?: { command?: string };
}

export type HookResult =
  | { kind: "allow"; context?: string; note?: string }
  | { kind: "block"; reason: string };

export const MAX_STOP_BLOCKS = 3;

/** wb コマンドの置き場所。記録の置き場所(WB_HOME)ではなく、このコード自体の場所から求める。 */
export function wbBin(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "bin");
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

const AUTONOMOUS = [
  "あなたは wb run から自走で動いています。あなたが止まるのは「あなたの番」を宣言したときだけです:",
  '- あなたにしか決められないことがあるとき: wb progress "<何を決めてほしいか、選択肢と私の案>" --status waiting',
  '- 完了条件を満たしたとき: wb progress "<何をして、どう確かめたか>" --status review',
  "- 自分で調べれば分かること、自分で決めてよいことは、聞かずに決めて進める。",
  "- 宣言すると監視エージェントが審査し、認められなければ指示つきで差し戻されます。",
  "- 画面の試作(モックアップ)は、プロジェクトの mockup/ に HTML で置く。wb の画面のタスクページにそのまま表示される。",
  "- Claude Docs にドキュメントを作ったら、そのリンク(https://claude.ai/artifact/…)を wb progress に書く。画面に「ドキュメントを開く」が出る。",
  "- 依存パッケージの追加、リポジトリの作成や公開範囲の変更、ログイン、外部への送信は、自分でせず --status waiting で依頼する。",
].join("\n");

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
  if (roleOf(record) === "supervisor") return { kind: "allow" };

  if (envFile) {
    appendFileSync(envFile, `export WB_SESSION_ID='${id}'\nexport PATH="${wbBin()}:$PATH"\n`);
  }

  const parts = [instructions(id)];
  if (roleOf(record) === "worker") parts.push(AUTONOMOUS);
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

  if (roleOf(record) === "supervisor") return { kind: "allow" };

  const allow = (note?: string): HookResult => {
    saveSession({ ...record, lastActiveAt: now, stopBlocks: 0 });
    return note ? { kind: "allow", note } : { kind: "allow" };
  };

  const changed = current !== null && current !== record.startFingerprint;
  let reason: string | null = null;
  if (changed && !record.task) {
    reason =
      "ファイルを変更しましたが、このセッションはタスクに紐づいていません。\n" +
      `wb task new --title "..." --goal "..." --done "..." で登録するか、wb task link <ID> で既存のタスクに紐づけてください。`;
  } else if (changed && current !== record.progressFingerprint) {
    reason =
      `タスク ${record.task} の進捗が、最後の変更のあとに書かれていません。\n` +
      'wb progress "<何をして、どこまで進んだか>" で書いてください(判断待ちなら --status waiting、確認してほしいなら --status review)。';
  }
  if (!reason && roleOf(record) === "worker" && !record.handoff) {
    reason =
      "まだ「あなたの番」を宣言していません。自分で進められることは続けてください。\n" +
      'あなたにしか決められないことがあるなら wb progress "..." --status waiting、完了したなら wb progress "..." --status review で宣言してから止まってください。';
  }
  if (!reason) return allow();

  const blocks = record.stopBlocks + 1;
  if (blocks > MAX_STOP_BLOCKS) {
    return allow(`workbench: ${MAX_STOP_BLOCKS}回続けて止めたため、止めるのをやめました。記録が抜けています。`);
  }
  saveSession({ ...record, lastActiveAt: now, stopBlocks: blocks });
  return { kind: "block", reason: `workbench: ${reason}(${blocks}/${MAX_STOP_BLOCKS} 回目)` };
}

/** PreToolUse(Bash): 自走中の実働エージェントにだけ、あなたの確認が要る操作を止める。 */
export function preBash(input: HookInput): HookResult {
  const id = input.session_id;
  const command = input.tool_input?.command;
  if (!id || !command) return { kind: "allow" };
  const record = loadSession(id);
  if (!record || roleOf(record) !== "worker") return { kind: "allow" };
  const what = needsYou(command);
  return what ? { kind: "block", reason: blockMessage(what) } : { kind: "allow" };
}
