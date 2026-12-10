import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir, wbHome } from "./paths.ts";
import { loadTask, WbError } from "./task.ts";
import { nowIso } from "./time.ts";

/** 同時に自走できるタスクの数。Pro プランの利用上限を早く使い切らないため。 */
export const MAX_RUNS = 3;

/** 自走しているプロセス(runs/<ID>.lock の持ち主)。止まったプロセスのロックは無視する。 */
export interface ActiveRun {
  pid: number;
  task: string;
  project: string;
  startedAt: string;
}

function runsDir(): string {
  return join(dataDir(), "runs");
}

export function runLockPath(taskId: string): string {
  return join(runsDir(), `${taskId}.lock`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function activeRuns(): ActiveRun[] {
  if (!existsSync(runsDir())) return [];
  const runs: ActiveRun[] = [];
  for (const file of readdirSync(runsDir()).filter((f) => f.endsWith(".lock"))) {
    try {
      const held = JSON.parse(readFileSync(join(runsDir(), file), "utf8")) as ActiveRun;
      if (alive(held.pid)) runs.push(held);
    } catch {
      // 書きかけのロックは数えない
    }
  }
  return runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export function writeRunLock(run: ActiveRun): () => void {
  mkdirSync(runsDir(), { recursive: true });
  writeFileSync(runLockPath(run.task), JSON.stringify(run));
  return () => {
    const path = runLockPath(run.task);
    if (existsSync(path) && (JSON.parse(readFileSync(path, "utf8")) as ActiveRun).pid === run.pid) rmSync(path, { force: true });
  };
}

/** そのタスクを今すぐ始められない理由。始められるなら null。 */
export function blockedBy(taskId: string, project: string, runs: readonly ActiveRun[]): string | null {
  if (runs.some((r) => r.task === taskId)) return "このタスクは自走中です。";
  const same = runs.find((r) => r.project === project);
  if (same) return `同じプロジェクト(${project === "." ? "workbench" : project})でタスク ${same.task} が自走中です。`;
  if (runs.length >= MAX_RUNS) return `同時に自走できるのは${MAX_RUNS}つまでです。`;
  return null;
}

export function runLogPath(taskId: string): string {
  return join(runsDir(), `${taskId}.log`);
}

export function readRunLog(taskId: string, lines = 30): string {
  const path = runLogPath(taskId);
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
}

export function runLogStamp(taskId: string): number {
  const path = runLogPath(taskId);
  return existsSync(path) ? statSync(path).mtimeMs : 0;
}

const CLI = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");

/**
 * wb run を画面から切り離して起動する。出力は runs/<ID>.log に追記する。
 * 起動した時点でロックを書き、wb run 自身がロックを取るまでの間に別のタスクを始めすぎないようにする。
 */
export function spawnRun(taskId: string, message?: string): void {
  const task = loadTask(taskId);
  mkdirSync(runsDir(), { recursive: true });
  const log = openSync(runLogPath(taskId), "a");
  const child = spawn(
    process.execPath,
    ["--no-warnings", CLI, "run", taskId, ...(message ? ["--message", message] : [])],
    { cwd: wbHome(), detached: true, stdio: ["ignore", log, log], env: process.env },
  );
  closeSync(log);
  if (child.pid !== undefined) writeRunLock({ pid: child.pid, task: taskId, project: task.project, startedAt: nowIso() });
  child.unref();
}

/** 自走を止める。wb run とそこから起動した claude をまとめて止め(プロセスグループごと)、終わるまで少し待つ。 */
export function stopRun(run: ActiveRun): void {
  try {
    process.kill(-run.pid, "SIGTERM");
  } catch {
    try {
      process.kill(run.pid, "SIGTERM");
    } catch {
      // もう止まっている
    }
  }
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 50 && alive(run.pid); i++) Atomics.wait(wait, 0, 0, 100);
  rmSync(runLockPath(run.task), { force: true });
}

// ---- 順番待ち ----

export interface QueueItem {
  task: string;
  message?: string;
  at: string;
}

function queuePath(): string {
  return join(dataDir(), "queue.json");
}

export function loadQueue(): QueueItem[] {
  return existsSync(queuePath()) ? (JSON.parse(readFileSync(queuePath(), "utf8")) as QueueItem[]) : [];
}

function saveQueue(items: readonly QueueItem[]): void {
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(queuePath(), `${JSON.stringify(items, null, 2)}\n`);
}

export function dequeue(taskId: string): boolean {
  const items = loadQueue();
  const rest = items.filter((q) => q.task !== taskId);
  if (rest.length !== items.length) saveQueue(rest);
  return rest.length !== items.length;
}

/** 自走の起動と停止。テストでは差し替える。 */
export interface Launcher {
  runs(): ActiveRun[];
  start(taskId: string, message?: string): void;
  stop(run: ActiveRun): void;
}

export const defaultLauncher: Launcher = { runs: activeRuns, start: spawnRun, stop: stopRun };

/** 自走させる。上限や同じプロジェクトの自走で始められなければ順番待ちに並べる(同じタスクは指示を差し替える)。 */
export function requestRun(launcher: Launcher, taskId: string, message?: string): "started" | "queued" {
  const task = loadTask(taskId);
  if (task.status === "done") throw new WbError("完了したタスクは自走できません。先に状態を変えてください。");
  const runs = launcher.runs();
  if (runs.some((r) => r.task === taskId)) throw new WbError("このタスクは自走中です。");
  if (blockedBy(taskId, task.project, runs) === null) {
    dequeue(taskId);
    launcher.start(taskId, message);
    return "started";
  }
  const item: QueueItem = message ? { task: taskId, message, at: nowIso() } : { task: taskId, at: nowIso() };
  saveQueue([...loadQueue().filter((q) => q.task !== taskId), item]);
  return "queued";
}

/** 順番待ちのうち、今始められるものを並んだ順に始める。始めたタスクの ID を返す。 */
export function pumpQueue(launcher: Launcher): string[] {
  const runs = [...launcher.runs()];
  const started: string[] = [];
  for (const item of loadQueue()) {
    let task;
    try {
      task = loadTask(item.task);
    } catch {
      dequeue(item.task);
      continue;
    }
    if (task.status === "done") {
      dequeue(item.task);
      continue;
    }
    if (blockedBy(task.id, task.project, runs) !== null) continue;
    dequeue(task.id);
    launcher.start(task.id, item.message);
    runs.push({ pid: 0, task: task.id, project: task.project, startedAt: nowIso() });
    started.push(task.id);
  }
  return started;
}

/** タスクを作れるプロジェクト: apps/ と learn/ の下のフォルダ(. や _ で始まるものを除く)と、最後に workbench 自体。 */
export function listProjects(): string[] {
  const projects: string[] = [];
  for (const group of ["apps", "learn"]) {
    const dir = join(wbHome(), group);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!/^[._]/.test(name) && statSync(join(dir, name)).isDirectory()) projects.push(`${group}/${name}`);
    }
  }
  return [...projects, "."];
}

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 雛形の種類(templates/<グループ>/<種類>)。_ で始まるものは共通部品なので除く。 */
export function listTemplates(): string[] {
  const root = join(REPO, "templates");
  const kinds: string[] = [];
  for (const group of readdirSync(root).sort()) {
    if (!statSync(join(root, group)).isDirectory()) continue;
    for (const kind of readdirSync(join(root, group)).sort()) {
      if (!kind.startsWith("_") && statSync(join(root, group, kind)).isDirectory()) kinds.push(`${group}/${kind}`);
    }
  }
  return kinds;
}

/** 雛形の種類から、作成先のグループ(apps / learn)を決める。 */
export function groupOf(kind: string): string {
  const group = kind.split("/")[0] ?? "";
  return group === "app" ? "apps" : group;
}

/** scripts/new で雛形からプロジェクトを作る。作ったプロジェクトのパス(apps/<名前> など)を返す。 */
export function createProject(kind: string, name: string): string {
  if (!listTemplates().includes(kind)) throw new WbError(`知らない雛形です: ${kind}`);
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) throw new WbError("名前は英小文字・数字・ハイフンで、英字から始めてください(41文字まで)。");
  const parent = join(wbHome(), groupOf(kind));
  if (existsSync(join(parent, name))) throw new WbError(`既にあります: ${groupOf(kind)}/${name}`);
  mkdirSync(parent, { recursive: true });
  const r = spawnSync(join(REPO, "scripts", "new"), [kind, name, parent], { encoding: "utf8", timeout: 5 * 60 * 1000 });
  if (r.status !== 0) throw new WbError(`プロジェクトを作れませんでした: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ")}`);
  return `${groupOf(kind)}/${name}`;
}
