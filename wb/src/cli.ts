import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { preBash, sessionStart, stop, type HookInput } from "./hooks.ts";
import { listProjects } from "./launch.ts";
import { DEFAULT_MINUTES, MAX_SENDBACKS, run } from "./runner.ts";
import { stopAllPreviews } from "./preview.ts";
import { startServer } from "./server.ts";
import { insideWorkbench } from "./paths.ts";
import { fingerprint, gitRoot, loadSession, saveSession, type Handoff } from "./session.ts";
import {
  addProgress, createTask, editTask, linkSession, listTasks, loadTask, parseStatus, sortForList,
  STATUS_LABEL, WbError, type Status, type Task,
} from "./task.ts";
import { ago, nowIso } from "./time.ts";

const USAGE = `使い方:
  wb ls [--all]                         タスクの一覧(完了を含めるなら --all)
  wb show <ID>                          タスクの詳細
  wb task new --title T --goal G --done D [--project P] [--status S]
                                        タスクを作り、このセッションに紐づける
  wb task link <ID>                     既存のタスクをこのセッションに紐づける
  wb task edit <ID> [--title T] [--goal G] [--done D] [--project P]
                                        タスクの題・目的・完了条件・プロジェクトを変える(人が使う)
  wb progress "<テキスト>" [--status S]  このセッションのタスクに進捗を書く
  wb status <ID> <状態>                 タスクの状態を変える(人が使う)
  wb run <ID> [--message "..."] [--minutes N]
                                        タスクを自走させる(実働と監視。あなたの番になるまで止まらない)
  wb serve [--port N]                   ブラウザの画面を開く(既定 http://127.0.0.1:4646)
  wb hook session-start | stop | pre-bash  Claude Code のフックから呼ばれる

状態: todo / doing / waiting / review / done
セッションは環境変数 WB_SESSION_ID か --session で指定します。`;

function sessionId(flag: string | undefined): string | null {
  return flag ?? process.env.WB_SESSION_ID ?? null;
}

/** セッションに紐づいたタスクと、そのセッションの記録を更新する。 */
function attach(task: Task, session: string | null): Task {
  if (!session) return task;
  const record = loadSession(session);
  if (record) saveSession({ ...record, task: task.id, lastActiveAt: nowIso() });
  return linkSession(task, session);
}

function markProgress(session: string | null, handoff?: Handoff): void {
  if (!session) return;
  const record = loadSession(session);
  if (!record) return;
  const root = gitRoot(record.cwd);
  saveSession({
    ...record,
    progressFingerprint: root ? fingerprint(root) : null,
    lastActiveAt: nowIso(),
    stopBlocks: 0,
    ...(handoff ? { handoff } : {}),
  });
}

function handoffOf(status: Status | undefined, text: string): Handoff | undefined {
  if (status === "waiting" || status === "review" || status === "done") return { status, text, at: nowIso() };
  return undefined;
}

function knownProject(project: string): string {
  if (!listProjects().includes(project)) {
    throw new WbError(`知らないプロジェクトです: ${project}(使えるもの: ${listProjects().join(", ")})`);
  }
  return project;
}

function currentProject(flag: string | undefined): string {
  if (flag) return flag;
  const root = gitRoot(process.cwd()) ?? process.cwd();
  const project = insideWorkbench(root);
  if (project === null) throw new WbError("workbench の外にいます。--project でプロジェクトを指定してください。");
  return project;
}

function line(task: Task): string {
  const last = task.log.at(-1);
  return [
    task.status.padEnd(8),
    task.id,
    task.project.padEnd(22),
    task.title,
    last ? `| ${last.text}` : "",
    `(${ago(task.updated)})`,
  ].join("  ");
}

function show(task: Task): string {
  return [
    `${task.id}  ${task.title}`,
    `状態: ${task.status}(${STATUS_LABEL[task.status]})  プロジェクト: ${task.project}`,
    `作成: ${task.created}  更新: ${task.updated}`,
    `セッション: ${task.sessions.join(", ") || "(なし)"}`,
    "",
    "目的:",
    task.goal,
    "",
    "完了条件:",
    task.done,
    "",
    "進捗:",
    ...task.log.map((e) => `  ${e.at.slice(0, 16).replace("T", " ")}${e.status ? ` [${e.status}]` : ""} ${e.text}`),
  ].join("\n");
}

function runHook(name: string | undefined): number {
  const raw = readFileSync(0, "utf8");
  const input = (raw.trim() ? JSON.parse(raw) : {}) as HookInput;
  if (name === "session-start") {
    const result = sessionStart(input, process.env.CLAUDE_ENV_FILE);
    if (result.kind === "allow" && result.context) {
      process.stdout.write(
        JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: result.context } }),
      );
    }
    return 0;
  }
  if (name === "stop") {
    const result = stop(input);
    if (result.kind === "block") {
      process.stderr.write(`${result.reason}\n`);
      return 2;
    }
    if (result.note) process.stderr.write(`${result.note}\n`);
    return 0;
  }
  if (name === "pre-bash") {
    const result = preBash(input);
    if (result.kind === "block") {
      process.stderr.write(`${result.reason}\n`);
      return 2;
    }
    return 0;
  }
  throw new WbError(`知らないフックです: ${name ?? "(なし)"}(session-start、stop、pre-bash)`);
}

export function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      all: { type: "boolean" },
      title: { type: "string" },
      goal: { type: "string" },
      done: { type: "string" },
      project: { type: "string" },
      status: { type: "string" },
      session: { type: "string" },
      port: { type: "string" },
      message: { type: "string" },
      minutes: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, sub, ...rest] = positionals;
  const session = sessionId(values.session);
  const status = values.status === undefined ? undefined : parseStatus(values.status);

  switch (command) {
    case undefined:
    case "help":
      console.log(USAGE);
      return 0;
    case "ls": {
      const tasks = sortForList(listTasks()).filter((t) => values.all || t.status !== "done");
      console.log(tasks.length ? tasks.map(line).join("\n") : "タスクはありません。");
      return 0;
    }
    case "show":
      if (!sub) throw new WbError("wb show <ID> の形で指定してください。");
      console.log(show(loadTask(sub)));
      return 0;
    case "task": {
      if (sub === "new") {
        const task = createTask({
          title: values.title ?? "",
          goal: values.goal ?? "",
          done: values.done ?? "",
          project: currentProject(values.project),
          ...(status ? { status } : {}),
          session,
        });
        attach(task, session);
        markProgress(session);
        console.log(`タスクを作りました: ${task.id}「${task.title}」`);
        return 0;
      }
      if (sub === "link") {
        const id = rest[0];
        if (!id) throw new WbError("wb task link <ID> の形で指定してください。");
        if (!session) throw new WbError("セッションが分かりません。WB_SESSION_ID か --session で指定してください。");
        const task = attach(loadTask(id), session);
        console.log(`このセッションをタスク ${task.id}「${task.title}」に紐づけました。`);
        return 0;
      }
      if (sub === "edit") {
        const id = rest[0];
        if (!id) throw new WbError("wb task edit <ID> --done \"...\" の形で指定してください。");
        const task = editTask(loadTask(id), {
          ...(values.title !== undefined ? { title: values.title } : {}),
          ...(values.goal !== undefined ? { goal: values.goal } : {}),
          ...(values.done !== undefined ? { done: values.done } : {}),
          ...(values.project !== undefined ? { project: knownProject(values.project) } : {}),
        });
        console.log(`タスク ${task.id} を変更しました。`);
        return 0;
      }
      throw new WbError("wb task new、wb task link、wb task edit のどれかを使ってください。");
    }
    case "progress": {
      const text = [sub, ...rest].filter((s) => s !== undefined).join(" ");
      if (!session) throw new WbError("セッションが分かりません。WB_SESSION_ID か --session で指定してください。");
      const record = loadSession(session);
      if (!record?.task) {
        throw new WbError("このセッションはタスクに紐づいていません。先に wb task new か wb task link を実行してください。");
      }
      const task = addProgress(loadTask(record.task), { text, session, ...(status ? { status } : {}) });
      markProgress(session, handoffOf(status, text));
      console.log(`進捗を記録しました: ${task.id}(${task.status})`);
      return 0;
    }
    case "status": {
      const [id, value] = [sub, rest[0]];
      if (!id || !value) throw new WbError("wb status <ID> <状態> の形で指定してください。");
      const task = loadTask(id);
      const next = parseStatus(value);
      addProgress(task, { text: `状態を ${next} に変更`, session, status: next });
      console.log(`タスク ${id} を ${next} にしました。`);
      return 0;
    }
    case "hook":
      return runHook(sub);
    case "run": {
      if (!sub) throw new WbError("wb run <ID> の形で指定してください。");
      const minutes = Number(values.minutes ?? DEFAULT_MINUTES);
      if (!Number.isInteger(minutes) || minutes <= 0) throw new WbError(`--minutes が不正です: ${values.minutes}`);
      const outcome = run({ taskId: sub, minutes, maxSendbacks: MAX_SENDBACKS, ...(values.message ? { message: values.message } : {}) });
      console.log(outcome === "user" ? "あなたの番です。wb show で確認してください。" : "上限に達したので止めました。wb show で確認してください。");
      return 0;
    }
    case "serve": {
      const port = Number(values.port ?? 4646);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new WbError(`ポート番号が不正です: ${values.port}`);
      startServer(port).then(
        ({ port: actual }) => {
          console.log(`workbench: http://127.0.0.1:${actual} (Ctrl-C で終了)`);
          // 画面を閉じたら、「動かしてみる」で起動したアプリも止める
          for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
            process.on(signal, () => {
              stopAllPreviews();
              process.exit(0);
            });
          }
        },
        (error: NodeJS.ErrnoException) => {
          const hint = error.code === "EADDRINUSE" ? `ポート ${port} は使用中です。--port で別の番号を指定してください。` : error.message;
          process.stderr.write(`wb: ${hint}\n`);
          process.exitCode = 1;
        },
      );
      return 0;
    }
    default:
      throw new WbError(`知らないコマンドです: ${command}\n\n${USAGE}`);
  }
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (error instanceof WbError) {
      process.stderr.write(`wb: ${error.message}\n`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
}
