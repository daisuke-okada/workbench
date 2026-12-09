import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

/** workbench のルート。テストでは WB_HOME で差し替える。 */
export function wbHome(): string {
  return resolve(process.env.WB_HOME ?? join(homedir(), "dev"));
}

export function dataDir(): string {
  return join(wbHome(), ".workbench");
}

export function tasksDir(): string {
  return join(dataDir(), "tasks");
}

export function sessionsDir(): string {
  return join(dataDir(), "sessions");
}

/** タスクのプロジェクト("apps/x" や ".")の作業フォルダ。 */
export function projectDir(project: string): string {
  return project === "." ? wbHome() : join(wbHome(), project);
}

/** シンボリックリンクを解決した実体のパス(存在しなければそのまま)。 */
function real(path: string): string {
  const absolute = resolve(path);
  return existsSync(absolute) ? realpathSync(absolute) : absolute;
}

/** path が workbench の中にあれば、ルートからの相対パス("." はルート自身)を返す。外なら null。 */
export function insideWorkbench(path: string): string | null {
  const rel = relative(real(wbHome()), real(path));
  if (rel === "") return ".";
  if (rel.startsWith("..") || rel.startsWith(sep)) return null;
  return rel;
}
