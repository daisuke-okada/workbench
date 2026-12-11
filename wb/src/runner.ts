import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { activeRuns, blockedBy, defaultLauncher, pumpQueue, writeRunLock } from "./launch.ts";
import { dataDir, projectDir } from "./paths.ts";
import { fingerprint, gitRoot, loadSession, saveSession, type Handoff, type SessionRecord } from "./session.ts";
import { commentLines, commentsSince } from "./comments.ts";
import { addProgress, linkSession, loadTask, WbError, type Task } from "./task.ts";
import { nowIso } from "./time.ts";

export const MAX_SENDBACKS = 3;
export const DEFAULT_MINUTES = 180;

/**
 * claude に渡さない環境変数。どれかが残っていると、サブスクリプションではなく
 * API やクラウドの従量課金で動いてしまう。
 */
export const BILLING_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
] as const;

export function claudeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const key of BILLING_ENV) delete env[key];
  return env;
}

/** --bare は API キーでしか動かないので、どの呼び出しにも付けない。 */
function checked(args: string[]): string[] {
  if (args.includes("--bare")) throw new WbError("--bare は API キーが必要なため使えません。");
  return args;
}

/**
 * claude.ai のコネクタのうち、自走でも使ってよい読み取り専用のもの。
 * 自走は確認ダイアログを出せず、ここに無いツールは拒否される。書き込み系(更新・共有・送信)は入れない。
 */
export const READ_ONLY_CONNECTOR_TOOLS = [
  "mcp__claude_ai_Google_Sheets__get_spreadsheet",
  "mcp__claude_ai_Google_Sheets__get_values",
];

/**
 * Claude Docs は、調べ物や学習のノートを書く場所なので自走でも書かせる。
 * 消す(delete)と外へ書き出す(export)は入れない。共有はこのコネクタではできない。
 */
export const DOCS_TOOLS = ["guide", "read", "query", "create", "update", "batch"].map((t) => `mcp__claude_ai_Claude_Docs__${t}`);

const WORKER_TOOLS = ["Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebSearch", "WebFetch", ...READ_ONLY_CONNECTOR_TOOLS, ...DOCS_TOOLS];
const SUPERVISOR_TOOLS = ["Read", "Glob", "Grep", "Bash(git diff:*)", "Bash(git status:*)", "Bash(git log:*)", ...["guide", "read", "query"].map((t) => `mcp__claude_ai_Claude_Docs__${t}`)];

export function workerArgs(message: string, session: string, resume: boolean): string[] {
  return checked([
    "-p", message,
    "--output-format", "json",
    ...(resume ? ["--resume", session] : ["--session-id", session]),
    "--permission-mode", "acceptEdits",
    "--allowedTools", ...WORKER_TOOLS,
  ]);
}

export function supervisorArgs(prompt: string, session: string): string[] {
  return checked([
    "-p", prompt,
    "--output-format", "json",
    "--session-id", session,
    "--allowedTools", ...SUPERVISOR_TOOLS,
  ]);
}

export interface ClaudeResult {
  text: string;
  ok: boolean;
  timedOut: boolean;
}

/** claude -p --output-format json の出力から、最後の発言を取り出す。 */
export function parseClaudeOutput(stdout: string): string {
  try {
    const data = JSON.parse(stdout) as { result?: unknown };
    if (typeof data.result === "string") return data.result;
  } catch {
    // JSON でなければ、そのまま使う
  }
  return stdout.trim();
}

export interface Verdict {
  decision: "user" | "continue";
  reason: string;
  instruction: string;
}

/** 監視エージェントの答えの最後の JSON を読む。読めなければ、安全側に倒して人に回す。 */
export function parseVerdict(text: string): Verdict {
  const candidates = text.match(/\{[^{}]*\}/g) ?? [];
  for (const raw of candidates.reverse()) {
    try {
      const v = JSON.parse(raw) as Partial<Record<keyof Verdict, unknown>>;
      if ((v.decision === "user" || v.decision === "continue") && typeof v.reason === "string") {
        return { decision: v.decision, reason: v.reason, instruction: typeof v.instruction === "string" ? v.instruction : "" };
      }
    } catch {
      // 次の候補を試す
    }
  }
  return { decision: "user", reason: "監視エージェントの答えを読めなかったため、あなたに回します。", instruction: "" };
}

export interface RunDeps {
  claude(args: string[], cwd: string, timeoutMs: number): ClaudeResult;
  verify(cwd: string): string;
  notify(text: string): void;
  log(line: string): void;
  now(): number;
  newId(): string;
  /** 自走が終わったあと。順番待ちのタスクを始める */
  after(): void;
}

/** WB_CLAUDE、公式インストーラーの置き場所、PATH の順に探す。画面から起動したときは PATH が通っていないことがある。 */
export function claudeBin(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WB_CLAUDE) return env.WB_CLAUDE;
  const installed = join(env.HOME ?? homedir(), ".local", "bin", "claude");
  return existsSync(installed) ? installed : "claude";
}

export const defaultDeps: RunDeps = {
  after() {
    pumpQueue(defaultLauncher);
  },
  claude(args, cwd, timeoutMs) {
    const r = spawnSync(claudeBin(), args, {
      cwd, env: claudeEnv(process.env), encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new WbError("claude コマンドが見つかりません。Claude Code の CLI をインストールしてログインしてください。");
    }
    const timedOut = r.signal === "SIGTERM" && r.status === null;
    return { text: parseClaudeOutput(r.stdout ?? ""), ok: r.status === 0, timedOut };
  },
  verify(cwd) {
    const script = join(cwd, "verify");
    if (!existsSync(script)) return "./verify はありません。";
    const r = spawnSync(script, [], { cwd, encoding: "utf8", timeout: 10 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
    const tail = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-40).join("\n");
    return r.status === 0 ? `./verify: 通過\n${tail}` : `./verify: 失敗(終了コード ${r.status ?? "なし"})\n${tail}`;
  },
  notify(text) {
    if (process.platform !== "darwin" || process.env.WB_NO_NOTIFY) return;
    spawnSync("osascript", [
      "-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "workbench"', "-e", "end run", text,
    ]);
  },
  log(line) {
    console.log(`${nowIso().slice(11, 19)} ${line}`);
  },
  now: () => Date.now(),
  newId: () => randomUUID(),
};

// ---- 状態 ----

interface RunState {
  worker: string;
  /** 前回の自走が終わったときの進捗の件数。これより後に画面で付いたコメントを次の自走で渡す */
  seen?: number;
}

function runsDir(): string {
  return join(dataDir(), "runs");
}

export function loadRunState(taskId: string): RunState | null {
  const path = join(runsDir(), `${taskId}.json`);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as RunState) : null;
}

function saveRunState(taskId: string, state: RunState): void {
  mkdirSync(runsDir(), { recursive: true });
  writeFileSync(join(runsDir(), `${taskId}.json`), `${JSON.stringify(state)}\n`);
}

/**
 * 同じタスク・同じプロジェクトの自走があるか、上限に達していれば始めない。
 * 画面から起動したときは起動元が先に自分の pid でロックを書いているので、それは数えない。
 */
function acquireLock(task: Task): () => void {
  const others = activeRuns().filter((r) => r.pid !== process.pid);
  const reason = blockedBy(task.id, task.project, others);
  if (reason) throw new WbError(reason);
  return writeRunLock({ pid: process.pid, task: task.id, project: task.project, startedAt: nowIso() });
}

// ---- プロンプト ----

function firstPrompt(task: Task, message: string | undefined): string {
  const history = task.log.slice(-8).map((e) => `- ${e.at.slice(0, 16).replace("T", " ")} ${e.text}`);
  return [
    `タスク ${task.id}「${task.title}」を進めてください。`,
    `目的: ${task.goal}`,
    `完了条件: ${task.done}`,
    ...(task.log.length > 1 ? ["これまでの経緯(古い順。前の作業は別のセッションで行われた):", ...history] : []),
    ...(message ? [`あなたからの指示: ${message}`] : []),
    "区切りごとに wb progress で進捗を書いてください。止まってよいのは、wb progress --status waiting か --status review で「あなたの番」を宣言したときだけです。",
  ].join("\n");
}

function notesPart(task: Task, seen: number | undefined): string[] {
  const notes = commentsSince(task, seen);
  return notes.length ? ["画面でもらったコメントと指示(古い順):", ...commentLines(notes)] : [];
}

/** claude が Pro プランの利用上限で止まったか。勝手に再試行はせず、人に返す。 */
export function isUsageLimit(result: ClaudeResult): boolean {
  return (!result.ok || result.text.length < 300) && /usage limit|hit your (usage )?limit|(5-hour|weekly) limit|limit reached/i.test(result.text);
}

const NUDGE =
  "「あなたの番」を宣言せずに止まりました。自分で進められることを続けてください。" +
  "人にしか決められないことがあるなら wb progress --status waiting、完了したなら --status review で宣言してください。";

function humanWords(task: Task): string[] {
  const words = task.log.filter((e) => e.session === null && e.text.startsWith("あなた:")).slice(-10);
  return words.length ? words.map((e) => `- ${e.text.replace(/^あなた:\s*/, "")}`) : ["- (なし)"];
}

function supervisorPrompt(task: Task, handoff: Handoff, lastWords: string, verify: string): string {
  const kind = handoff.status === "waiting" ? "waiting(人の判断待ち)" : "review(完了の確認待ち)";
  return [
    "あなたは監視役です。実働エージェントが「あなたの番」を宣言して止まろうとしています。",
    "その宣言が正しいかを審査してください。ファイルは変更しないでください。",
    "",
    `タスク: ${task.title}`,
    `目的: ${task.goal}`,
    `完了条件: ${task.done}`,
    "あなた(人)の最近の指示(古い順):",
    ...humanWords(task),
    `宣言: ${kind}`,
    `宣言の内容: ${handoff.text}`,
    "",
    "実働エージェントの最後の発言:",
    lastWords.slice(-4000),
    "",
    verify,
    "",
    "判断の基準:",
    "- 人の最近の指示が目的や完了条件と食い違うときは、人の最新の指示を優先する。",
    "- waiting: 人にしか決められないこと(好み、方針、費用、公開、権限、外部への影響)なら user。調べれば分かること、妥当な既定値で決められることなら continue。",
    "- review: git status と git diff で実際の変更を確かめ、完了条件をすべて満たし ./verify も通っているなら user。足りなければ continue。",
    "- 依存パッケージの追加、リポジトリの作成、ログイン、外部への送信の依頼は user。",
    "",
    "最後の行に、次の形の JSON だけを1行で出力してください:",
    '{"decision":"user または continue","reason":"判断の理由を1文で","instruction":"continue のとき、実働エージェントへの具体的な指示"}',
  ].join("\n");
}

// ---- 本体 ----

export interface RunOptions {
  taskId: string;
  message?: string;
  maxSendbacks?: number;
  minutes?: number;
}

export type RunOutcome = "user" | "limit";

function newRecord(id: string, cwd: string, task: Task, role: "worker" | "supervisor"): SessionRecord {
  const now = nowIso();
  const root = gitRoot(cwd);
  return {
    id, cwd, project: task.project, task: role === "worker" ? task.id : null, startedAt: now, lastActiveAt: now,
    startFingerprint: root ? fingerprint(root) : null, progressFingerprint: null, stopBlocks: 0,
    role, handoff: null,
  };
}

export function run(options: RunOptions, deps: RunDeps = defaultDeps): RunOutcome {
  const release = acquireLock(loadTask(options.taskId));
  try {
    return runLocked(options, deps);
  } finally {
    release();
    deps.after();
  }
}

function runLocked(options: RunOptions, deps: RunDeps): RunOutcome {
  const maxSendbacks = options.maxSendbacks ?? MAX_SENDBACKS;
  const deadline = deps.now() + (options.minutes ?? DEFAULT_MINUTES) * 60_000;
  let task = loadTask(options.taskId);
  if (task.status === "done") throw new WbError(`タスク ${task.id} は完了しています。続けるなら先に状態を変えてください。`);
  const cwd = projectDir(task.project);
  if (!existsSync(cwd)) throw new WbError(`プロジェクトのフォルダがありません: ${cwd}`);

  // claude のセッションは作業フォルダごとに保存されるので、プロジェクトを移したタスクは新しいセッションで始める
  const state = loadRunState(task.id);
  let resume = state !== null && loadSession(state.worker)?.cwd === cwd;
  const worker = resume && state ? state.worker : deps.newId();
  if (!resume) {
    saveSession(newRecord(worker, cwd, task, "worker"));
    task = linkSession(task, worker);
    saveRunState(task.id, state?.seen === undefined ? { worker } : { worker, seen: state.seen });
  }

  let message = resume
    ? [options.message ? `あなたからの返事です: ${options.message}` : "続けてください。", ...notesPart(task, state?.seen)].join("\n")
    : [firstPrompt(task, options.message), ...notesPart(task, state?.seen)].join("\n");
  task = addProgress(task, {
    text: options.message ? `あなた: ${options.message}` : "wb run で自走を開始",
    session: null,
    status: "doing",
  });
  // ここまでのコメントと指示は渡した。以降に画面で付いたものは、次に実働へ話しかけるときに渡す
  let seen = task.log.length;
  const takeNotes = (): string[] => {
    const current = loadTask(task.id);
    const part = notesPart(current, seen);
    seen = current.log.length;
    return part;
  };
  const markSeen = () => saveRunState(task.id, { worker, seen });

  let sendbacks = 0;
  const stopHere = (text: string): RunOutcome => {
    addProgress(loadTask(task.id), { text, session: null, status: "waiting" });
    deps.notify(`${task.title}: ${text}`);
    deps.log(text);
    markSeen();
    return "limit";
  };

  for (;;) {
    const remaining = deadline - deps.now();
    if (remaining <= 0) return stopHere(`時間の上限(${options.minutes ?? DEFAULT_MINUTES}分)に達したので止めました。`);

    const before = loadSession(worker);
    if (before) saveSession({ ...before, handoff: null, stopBlocks: 0 });
    deps.log(`実働エージェントを${resume ? "再開" : "起動"}します`);
    const result = deps.claude(workerArgs(message, worker, resume), cwd, remaining);
    resume = true;
    if (result.timedOut) return stopHere(`時間の上限(${options.minutes ?? DEFAULT_MINUTES}分)に達したので止めました。`);
    if (isUsageLimit(result)) return stopHere(`Claude の利用上限に達したので止めました。${oneLine(result.text)}`);

    const handoff = loadSession(worker)?.handoff ?? null;
    let next: string;
    if (!handoff) {
      next = NUDGE;
      deps.log("宣言せずに止まりました");
      if (sendbacks >= maxSendbacks) return stopHere(`差し戻しが${maxSendbacks}回続いたので止めました。最後の発言: ${oneLine(result.text)}`);
      addProgress(loadTask(task.id), { text: "監視: 宣言せずに止まったので、続けさせました", session: null });
    } else {
      deps.log(`宣言: ${handoff.status} ${handoff.text}`);
      const supervisor = deps.newId();
      saveSession(newRecord(supervisor, cwd, task, "supervisor"));
      const review = deps.claude(
        supervisorArgs(supervisorPrompt(loadTask(task.id), handoff, result.text, deps.verify(cwd)), supervisor), cwd, Math.max(deadline - deps.now(), 60_000),
      );
      if (isUsageLimit(review)) return stopHere(`Claude の利用上限に達したので止めました。${oneLine(review.text)}`);
      const verdict = parseVerdict(review.text);
      if (verdict.decision === "user") {
        const status = handoff.status === "waiting" ? "waiting" : "review";
        addProgress(loadTask(task.id), { text: `監視: 承認。${verdict.reason}`, session: null, status });
        deps.notify(`${task.title}: あなたの番です(${status === "waiting" ? "返事待ち" : "確認待ち"})`);
        deps.log(`あなたの番です: ${verdict.reason}`);
        markSeen();
        return "user";
      }
      if (sendbacks >= maxSendbacks) return stopHere(`差し戻しが${maxSendbacks}回続いたので止めました。最後の指摘: ${verdict.reason}`);
      addProgress(loadTask(task.id), { text: `監視: 差し戻し。${verdict.reason}`, session: null, status: "doing" });
      next = `監視エージェントからの差し戻しです。\n理由: ${verdict.reason}\n指示: ${verdict.instruction || "宣言の前に、足りないところを進めてください。"}`;
    }
    sendbacks += 1;
    message = [next, ...takeNotes()].join("\n");
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").slice(0, 200);
}
