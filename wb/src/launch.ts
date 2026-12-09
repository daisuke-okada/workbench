import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir, wbHome } from "./paths.ts";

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

/** タスクを作れるプロジェクト: workbench 自体と、apps/ と learn/ の下のフォルダ。 */
export function listProjects(): string[] {
  const projects = ["."];
  for (const group of ["apps", "learn"]) {
    const dir = join(wbHome(), group);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.startsWith(".") && statSync(join(dir, name)).isDirectory()) projects.push(`${group}/${name}`);
    }
  }
  return projects;
}
