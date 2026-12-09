import { existsSync, readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import {
  createProject, currentRun, listProjects, listTemplates, readRunLog, runLogStamp, spawnRun, stopRun, type ActiveRun,
} from "./launch.ts";
import { addComment, commentLines, commentsSince } from "./comments.ts";
import { listMockups, readMockupFile } from "./mockup.ts";
import { PICK_SCRIPT } from "./pick.ts";
import { loadRunState } from "./runner.ts";
import { tasksDir } from "./paths.ts";
import { NEW_PROJECT, renderList, renderTask } from "./render.ts";
import { addProgress, createTask, listTasks, loadTask, parseStatus, sortForList, WbError } from "./task.ts";

/**
 * ローカル専用の画面。安全のため:
 * - 127.0.0.1 にだけ bind する
 * - Host ヘッダが 127.0.0.1 / localhost 以外なら拒否(DNS リバインディング対策)
 * - 書き込み(POST)と API は X-WB ヘッダ必須。他のサイトからのフォーム送信や fetch では付けられない(CSRF 対策)
 * - モックアップ(エージェントが書いた HTML)は別ポート = 別オリジンから配信する。
 *   自分のオリジンで localStorage などは普通に動き、wb の API には X-WB ヘッダを付けられないので届かない。
 */
export const HOST = "127.0.0.1";

/** 自走の起動と停止。テストでは差し替える。 */
export interface Launcher {
  current(): ActiveRun | null;
  start(taskId: string, message?: string): void;
  stop(run: ActiveRun): void;
}

export const defaultLauncher: Launcher = { current: currentRun, start: spawnRun, stop: stopRun };

function allowedHost(header: string | undefined, port: number): boolean {
  return header === `127.0.0.1:${port}` || header === `localhost:${port}`;
}

/** タスクの記録か自走の状態が変わると値が変わる。画面の自動更新に使う。 */
export function stamp(launcher: Launcher = defaultLauncher): string {
  const run = launcher.current();
  const runPart = run ? `${run.task}:${runLogStamp(run.task)}` : "idle";
  if (!existsSync(tasksDir())) return `0|${runPart}`;
  const files = readdirSync(tasksDir()).filter((f) => f.endsWith(".md"));
  const latest = files.reduce((max, f) => Math.max(max, statSync(join(tasksDir(), f)).mtimeMs), 0);
  return `${files.length}:${latest}|${runPart}`;
}

function send(res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8", frameSrc = "'none'"): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-src ${frameSrc}`,
  });
  res.end(body);
}

const PICK_PATH = "/__wb/pick.js";

/** 画面から「場所を指す」ためのスクリプトを、モックアップの HTML の最後に差し込む。 */
export function withPickScript(source: string): string {
  const tag = `<script src="${PICK_PATH}"></script>`;
  const end = source.toLowerCase().lastIndexOf("</body>");
  return end === -1 ? source + tag : source.slice(0, end) + tag + source.slice(end);
}

/** モックアップ用のポートの処理。GET でモックアップのファイルを返すだけ。外への通信は CSP で止める。 */
export function handleMockup(req: IncomingMessage, res: ServerResponse, port: number, mainPort: number): void {
  if (!allowedHost(req.headers.host, port)) return send(res, 403, "このサーバーはローカルからのみ使えます。");
  const path = new URL(req.url ?? "/", `http://${HOST}:${port}`).pathname;
  const headers = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      `default-src 'self' 'unsafe-inline' data: blob:; connect-src 'self'; form-action 'none'; frame-ancestors http://${HOST}:${mainPort} http://localhost:${mainPort}`,
  };
  if (req.method === "GET" && path === PICK_PATH) {
    res.writeHead(200, { ...headers, "Content-Type": "text/javascript; charset=utf-8" });
    return void res.end(PICK_SCRIPT);
  }
  const match = /^\/t\/([0-9]{8}-[0-9a-f]{4})\/(.+)$/.exec(path);
  if (req.method !== "GET" || !match?.[1] || !match[2]) return send(res, 404, "見つかりません。");
  let file: { body: Buffer; type: string } | null = null;
  try {
    file = readMockupFile(loadTask(match[1]).project, decodeURIComponent(match[2]));
  } catch (error) {
    if (!(error instanceof WbError || error instanceof URIError)) throw error;
  }
  if (!file) return send(res, 404, "見つかりません。");
  res.writeHead(200, { ...headers, "Content-Type": file.type });
  res.end(file.type.startsWith("text/html") ? withPickScript(file.body.toString("utf8")) : file.body);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 16_384) throw new WbError("リクエストが大きすぎます。");
    chunks.push(chunk as Buffer);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new WbError("JSON のオブジェクトを送ってください。");
  return value as Record<string, unknown>;
}

function field(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value : "";
}

function startRun(launcher: Launcher, taskId: string, message: string): void {
  const running = launcher.current();
  if (running) throw new WbError(`タスク ${running.task} が自走中です。同時に自走できるのは1つだけです。`);
  const trimmed = message.replace(/\s*\n\s*/g, " ").trim();
  if (trimmed) launcher.start(taskId, trimmed);
  else launcher.start(taskId);
}

export async function handle(
  req: IncomingMessage, res: ServerResponse, port: number, launcher: Launcher = defaultLauncher, mockupPort: number | null = null,
): Promise<void> {
  if (!allowedHost(req.headers.host, port)) return send(res, 403, "このサーバーはローカルからのみ使えます。");
  const url = new URL(req.url ?? "/", `http://${HOST}:${port}`);
  const path = url.pathname;
  const isApi = path.startsWith("/api/") || req.method !== "GET";
  if (isApi && req.headers["x-wb"] !== "1") return send(res, 403, "X-WB ヘッダが必要です。");
  const json = "application/json; charset=utf-8";
  const htmlType = "text/html; charset=utf-8";

  try {
    if (req.method === "GET" && path === "/") {
      const running = launcher.current()?.task ?? null;
      const view = { projects: listProjects(), templates: listTemplates(), running, selected: url.searchParams.get("project") };
      return send(res, 200, renderList(sortForList(listTasks()), new Date(), view), htmlType);
    }
    if (req.method === "GET" && path === "/api/stamp") return send(res, 200, stamp(launcher));
    if (req.method === "GET" && path === "/api/tasks") return send(res, 200, JSON.stringify(sortForList(listTasks())), json);
    if (req.method === "POST" && path === "/projects") {
      const body = await readJson(req);
      const project = createProject(field(body, "kind"), field(body, "name"));
      return send(res, 200, JSON.stringify({ redirect: `/?project=${encodeURIComponent(project)}` }), json);
    }
    if (req.method === "POST" && path === "/tasks") {
      const body = await readJson(req);
      const fields = { title: field(body, "title"), goal: field(body, "goal"), done: field(body, "done") };
      for (const [label, value] of [["題", fields.title], ["目的", fields.goal], ["完了条件", fields.done]] as const) {
        if (!value.trim()) throw new WbError(`${label}を書いてください。`);
      }
      let project = field(body, "project");
      if (project === "") throw new WbError("プロジェクトを選んでください。");
      if (project === NEW_PROJECT) project = createProject(field(body, "newKind"), field(body, "newName"));
      else if (!listProjects().includes(project)) throw new WbError(`知らないプロジェクトです: ${project}`);
      const task = createTask({ ...fields, project, status: "todo" });
      if (body.run === true) startRun(launcher, task.id, "");
      return send(res, 200, JSON.stringify({ redirect: `/t/${task.id}` }), json);
    }

    const detail = /^\/t\/([0-9]{8}-[0-9a-f]{4})(?:\/(status|run|stop|comment))?$/.exec(path);
    if (detail?.[1]) {
      const id = detail[1];
      const action = detail[2];
      if (req.method === "GET" && !action) {
        const running = launcher.current();
        const task = loadTask(id);
        const mockupBase = mockupPort === null ? null : `http://${HOST}:${mockupPort}/t/${id}/`;
        const mockups = mockupBase ? { base: mockupBase, files: listMockups(task.project) } : null;
        const pending = commentLines(commentsSince(task, loadRunState(id)?.seen));
        const view = { running: running?.task === id, busy: running !== null, log: readRunLog(id), mockups, pending };
        return send(res, 200, renderTask(task, new Date(), view), htmlType, mockupPort === null ? "'none'" : `http://${HOST}:${mockupPort}`);
      }
      if (req.method === "POST" && action === "status") {
        const status = parseStatus(field(await readJson(req), "status"));
        const task = loadTask(id);
        if (task.status !== status) addProgress(task, { text: `画面から状態を ${status} に変更`, session: null, status });
        return send(res, 200, "{}", json);
      }
      if (req.method === "POST" && action === "comment") {
        const body = await readJson(req);
        addComment(loadTask(id), { file: field(body, "file"), target: field(body, "target"), text: field(body, "text") });
        return send(res, 200, "{}", json);
      }
      if (req.method === "POST" && action === "run") {
        const body = await readJson(req);
        if (loadTask(id).status === "done") throw new WbError("完了したタスクは自走できません。先に状態を変えてください。");
        startRun(launcher, id, field(body, "message"));
        return send(res, 200, "{}", json);
      }
      if (req.method === "POST" && action === "stop") {
        const running = launcher.current();
        if (running?.task !== id) throw new WbError("このタスクは自走していません。");
        launcher.stop(running);
        addProgress(loadTask(id), { text: "あなた: 画面から自走を止めた", session: null, status: "waiting" });
        return send(res, 200, "{}", json);
      }
    }
    return send(res, 404, "見つかりません。");
  } catch (error) {
    if (error instanceof WbError) return send(res, 400, error.message);
    if (error instanceof SyntaxError) return send(res, 400, "JSON の形式が違います。");
    throw error;
  }
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => resolve((server.address() as { port: number }).port));
  });
}

function onError(res: ServerResponse) {
  return (error: unknown) => {
    console.error(error);
    if (!res.headersSent) send(res, 500, "サーバーでエラーが起きました。");
  };
}

/** 画面のサーバーと、モックアップ用のサーバー(空いているポート)を立てる。画面を閉じると両方閉じる。 */
export async function startServer(port: number, launcher: Launcher = defaultLauncher): Promise<{ server: Server; port: number; mockupPort: number }> {
  let mainPort = 0;
  let mockupPort = 0;
  const mockupServer = createServer((req, res) => {
    try {
      handleMockup(req, res, mockupPort, mainPort);
    } catch (error) {
      onError(res)(error);
    }
  });
  const server = createServer((req, res) => {
    handle(req, res, mainPort, launcher, mockupPort).catch(onError(res));
  });
  mockupPort = await listen(mockupServer, 0);
  try {
    mainPort = await listen(server, port);
  } catch (error) {
    mockupServer.close();
    throw error;
  }
  server.on("close", () => mockupServer.close());
  return { server, port: mainPort, mockupPort };
}
