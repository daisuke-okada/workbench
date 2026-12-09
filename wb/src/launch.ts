import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir, wbHome } from "./paths.ts";
import { WbError } from "./task.ts";

/** 自走しているプロセス(run.lock の持ち主)。止まったプロセスのロックは無視する。 */
export interface ActiveRun {
  pid: number;
  task: string;
}

export function lockPath(): string {
  return join(dataDir(), "run.lock");
}

export function currentRun(): ActiveRun | null {
  if (!existsSync(lockPath())) return null;
  const held = JSON.parse(readFileSync(lockPath(), "utf8")) as ActiveRun;
  try {
    process.kill(held.pid, 0);
    return held;
  } catch {
    return null;
  }
}

export function runLogPath(taskId: string): string {
  return join(dataDir(), "runs", `${taskId}.log`);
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

/** wb run を画面から切り離して起動する。出力は runs/<ID>.log に追記する。 */
export function spawnRun(taskId: string, message?: string): void {
  mkdirSync(dirname(runLogPath(taskId)), { recursive: true });
  const log = openSync(runLogPath(taskId), "a");
  const child = spawn(
    process.execPath,
    ["--no-warnings", CLI, "run", taskId, ...(message ? ["--message", message] : [])],
    { cwd: wbHome(), detached: true, stdio: ["ignore", log, log], env: process.env },
  );
  child.unref();
  closeSync(log);
}

/** 自走を止める。wb run とそこから起動した claude をまとめて止める(プロセスグループごと)。 */
export function stopRun(run: ActiveRun): void {
  try {
    process.kill(-run.pid, "SIGTERM");
  } catch {
    process.kill(run.pid, "SIGTERM");
  }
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
