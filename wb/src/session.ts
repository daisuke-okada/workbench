import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsDir } from "./paths.ts";
import { WbError, type Status } from "./task.ts";

/** interactive: 人が直接話すセッション。worker / supervisor: wb run が起動する実働と監視。 */
export type SessionRole = "interactive" | "worker" | "supervisor";

/** 実働エージェントが「あなたの番」を宣言した内容。wb run が次に動かす前に消す。 */
export interface Handoff {
  status: Extract<Status, "waiting" | "review" | "done">;
  text: string;
  at: string;
}

export interface SessionRecord {
  id: string;
  cwd: string;
  /** workbench ルートからのプロジェクトの相対パス */
  project: string;
  task: string | null;
  startedAt: string;
  lastActiveAt: string;
  /** セッション開始時の作業ツリーの指紋。変化が無ければ「質問だけのセッション」とみなす */
  startFingerprint: string | null;
  /** 最後に進捗を書いたときの指紋 */
  progressFingerprint: string | null;
  /** Stop フックで続けて止めた回数 */
  stopBlocks: number;
  role?: SessionRole;
  handoff?: Handoff | null;
}

export function roleOf(record: SessionRecord): SessionRole {
  return record.role ?? "interactive";
}

function sessionPath(id: string): string {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(id)) throw new WbError(`セッション ID の形式が違います: ${id}`);
  return join(sessionsDir(), `${id}.json`);
}

export function loadSession(id: string): SessionRecord | null {
  const path = sessionPath(id);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as SessionRecord;
}

export function saveSession(record: SessionRecord): void {
  mkdirSync(sessionsDir(), { recursive: true });
  const path = sessionPath(record.id);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

export function listSessions(): SessionRecord[] {
  if (!existsSync(sessionsDir())) return [];
  return readdirSync(sessionsDir())
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(sessionsDir(), f), "utf8")) as SessionRecord);
}

// ---- git ----

function git(cwd: string, ...args: string[]): string | null {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

export function gitRoot(cwd: string): string | null {
  return git(cwd, "rev-parse", "--show-toplevel")?.trim() || null;
}

/** 未追跡ファイル(.gitignore 対象を除く)の中身のハッシュ一覧。 */
function untrackedHashes(root: string): string {
  const files = git(root, "ls-files", "--others", "--exclude-standard");
  if (!files?.trim()) return "";
  const result = spawnSync("git", ["-C", root, "hash-object", "--stdin-paths"], { input: files, encoding: "utf8" });
  return result.status === 0 ? result.stdout : "";
}

/** HEAD、変更ファイル一覧、差分、未追跡ファイルの中身から作る指紋。作業ツリーが変わると値が変わる。 */
export function fingerprint(root: string): string | null {
  const head = git(root, "rev-parse", "HEAD") ?? "no-head";
  const status = git(root, "status", "--porcelain");
  if (status === null) return null;
  const diff = git(root, "diff", "HEAD") ?? git(root, "diff") ?? "";
  return createHash("sha256")
    .update(head).update(status).update(diff).update(untrackedHashes(root))
    .digest("hex").slice(0, 16);
}
