import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tasksDir } from "./paths.ts";
import { nowIso } from "./time.ts";

export const STATUSES = ["todo", "doing", "waiting", "review", "done"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<Status, string> = {
  todo: "未着手",
  doing: "進行中",
  waiting: "返事待ち",
  review: "確認待ち",
  done: "完了",
};

export function parseStatus(value: string): Status {
  const found = STATUSES.find((s) => s === value);
  if (!found) {
    throw new WbError(`状態は ${STATUSES.join(" / ")} のどれかです(指定: ${value})`);
  }
  return found;
}

export interface LogEntry {
  at: string;
  session: string | null;
  status: Status | null;
  text: string;
}

export interface Task {
  id: string;
  title: string;
  status: Status;
  project: string;
  created: string;
  updated: string;
  sessions: string[];
  goal: string;
  done: string;
  log: LogEntry[];
}

/** 利用者に見せるエラー。メッセージに「どうすればよいか」を含める。 */
export class WbError extends Error {}

function singleLine(name: string, value: string): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new WbError(`${name} が空です。`);
  if (/[\r\n]/.test(trimmed)) throw new WbError(`${name} は1行で書いてください。`);
  return trimmed;
}

export function newTaskId(date: Date = new Date()): string {
  const ymd = nowIso(date).slice(0, 10).replaceAll("-", "");
  return `${ymd}-${randomBytes(3).toString("hex").slice(0, 4)}`;
}

export function createTask(input: {
  title: string;
  goal: string;
  done: string;
  project: string;
  status?: Status;
  session?: string | null;
}): Task {
  const now = nowIso();
  const status = input.status ?? "doing";
  const task: Task = {
    id: newTaskId(),
    title: singleLine("タイトル(--title)", input.title),
    status,
    project: singleLine("プロジェクト", input.project),
    created: now,
    updated: now,
    sessions: input.session ? [input.session] : [],
    goal: input.goal.trim(),
    done: input.done.trim(),
    log: [{ at: now, session: input.session ?? null, status, text: "タスクを作成" }],
  };
  if (task.goal === "") throw new WbError("目的(--goal)が空です。何のためのタスクかを書いてください。");
  if (task.done === "") throw new WbError("完了条件(--done)が空です。何が満たされたら完了かを書いてください。");
  saveTask(task);
  return task;
}

export function addProgress(task: Task, entry: { text: string; session: string | null; status?: Status }): Task {
  const at = nowIso();
  const status = entry.status ?? null;
  const next: Task = {
    ...task,
    status: status ?? task.status,
    updated: at,
    log: [...task.log, { at, session: entry.session, status, text: singleLine("進捗", entry.text) }],
  };
  saveTask(next);
  return next;
}

/** 人がタイトル・目的・完了条件を変える。変えた内容は進捗ログにも残す。 */
export function editTask(task: Task, changes: { title?: string; goal?: string; done?: string; project?: string }): Task {
  const labels = { title: "タイトル", goal: "目的", done: "完了条件", project: "プロジェクト" } as const;
  let next: Task = { ...task };
  const notes: string[] = [];
  for (const key of ["title", "goal", "done", "project"] as const) {
    const value = changes[key];
    if (value === undefined) continue;
    next = { ...next, [key]: singleLine(labels[key], value) };
    notes.push(`${labels[key]}を「${next[key]}」に変更`);
  }
  if (notes.length === 0) throw new WbError("--title、--goal、--done、--project のどれかを指定してください。");
  saveTask(next);
  return addProgress(next, { text: `あなた: ${notes.join("、")}`, session: null });
}

export function linkSession(task: Task, session: string): Task {
  if (task.sessions.includes(session)) return task;
  const next: Task = { ...task, sessions: [...task.sessions, session], updated: nowIso() };
  saveTask(next);
  return next;
}

// ---- 保存形式(Markdown) ----

const LOG_LINE = /^- (\S+) \[([^\]]*)\](?: \{(\w+)\})? (.*)$/;

export function serializeTask(task: Task): string {
  const log = task.log
    .map((e) => `- ${e.at} [${e.session ?? "-"}]${e.status ? ` {${e.status}}` : ""} ${e.text}`)
    .join("\n");
  return [
    "---",
    `id: ${task.id}`,
    `title: ${task.title}`,
    `status: ${task.status}`,
    `project: ${task.project}`,
    `created: ${task.created}`,
    `updated: ${task.updated}`,
    `sessions: ${task.sessions.join(", ")}`,
    "---",
    "",
    "## 目的",
    "",
    task.goal,
    "",
    "## 完了条件",
    "",
    task.done,
    "",
    "## 進捗",
    "",
    log,
    "",
  ].join("\n");
}

export function parseTask(text: string, source = "タスク"): Task {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new WbError(`${source}: 先頭の --- で囲まれた項目が見つかりません。`);
  const meta = new Map<string, string>();
  for (const line of (match[1] ?? "").split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const need = (key: string): string => {
    const value = meta.get(key);
    if (value === undefined || value === "") throw new WbError(`${source}: ${key} がありません。`);
    return value;
  };

  const sections = new Map<string, string>();
  let current: string | null = null;
  const lines: string[] = [];
  const flush = () => {
    if (current !== null) sections.set(current, lines.join("\n").trim());
    lines.length = 0;
  };
  for (const line of (match[2] ?? "").split("\n")) {
    if (line.startsWith("## ")) {
      flush();
      current = line.slice(3).trim();
    } else {
      lines.push(line);
    }
  }
  flush();

  const log: LogEntry[] = [];
  for (const line of (sections.get("進捗") ?? "").split("\n")) {
    const m = LOG_LINE.exec(line);
    if (!m) continue;
    const session = m[2] && m[2] !== "-" ? m[2] : null;
    log.push({ at: m[1] ?? "", session, status: m[3] ? parseStatus(m[3]) : null, text: m[4] ?? "" });
  }

  return {
    id: need("id"),
    title: need("title"),
    status: parseStatus(need("status")),
    project: need("project"),
    created: need("created"),
    updated: need("updated"),
    sessions: (meta.get("sessions") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    goal: sections.get("目的") ?? "",
    done: sections.get("完了条件") ?? "",
    log,
  };
}

// ---- 読み書き ----

function taskPath(id: string): string {
  if (!/^[0-9]{8}-[0-9a-f]{4}$/.test(id)) throw new WbError(`タスク ID の形式が違います: ${id}(例: 20261210-a1b2)`);
  return join(tasksDir(), `${id}.md`);
}

export function saveTask(task: Task): void {
  mkdirSync(tasksDir(), { recursive: true });
  const path = taskPath(task.id);
  writeFileSync(`${path}.tmp`, serializeTask(task));
  renameSync(`${path}.tmp`, path);
}

export function loadTask(id: string): Task {
  const path = taskPath(id);
  if (!existsSync(path)) throw new WbError(`タスク ${id} が見つかりません。wb ls --all で ID を確かめてください。`);
  return parseTask(readFileSync(path, "utf8"), `タスク ${id}`);
}

export function listTasks(): Task[] {
  if (!existsSync(tasksDir())) return [];
  return readdirSync(tasksDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => parseTask(readFileSync(join(tasksDir(), f), "utf8"), f));
}

/** 自分が動くべきもの(返事待ち・確認待ち)を上に、同じ状態なら新しく動いた順。 */
const ORDER: Record<Status, number> = { waiting: 0, review: 1, doing: 2, todo: 3, done: 4 };
export function sortForList(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.updated.localeCompare(a.updated));
}
