import { existsSync, readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { tasksDir } from "./paths.ts";
import { renderList, renderTask } from "./render.ts";
import { addProgress, listTasks, loadTask, parseStatus, sortForList, WbError } from "./task.ts";

/**
 * ローカル専用の画面。安全のため:
 * - 127.0.0.1 にだけ bind する
 * - Host ヘッダが 127.0.0.1 / localhost 以外なら拒否(DNS リバインディング対策)
 * - 書き込み(POST)と API は X-WB ヘッダ必須。他のサイトからのフォーム送信や fetch では付けられない(CSRF 対策)
 */
export const HOST = "127.0.0.1";

function allowedHost(header: string | undefined, port: number): boolean {
  return header === `127.0.0.1:${port}` || header === `localhost:${port}`;
}

/** タスクの記録が変わると値が変わる。画面の自動更新に使う。 */
export function stamp(): string {
  if (!existsSync(tasksDir())) return "0";
  const files = readdirSync(tasksDir()).filter((f) => f.endsWith(".md"));
  const latest = files.reduce((max, f) => Math.max(max, statSync(join(tasksDir(), f)).mtimeMs), 0);
  return `${files.length}:${latest}`;
}

function send(res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8"): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 16_384) throw new WbError("リクエストが大きすぎます。");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function handle(req: IncomingMessage, res: ServerResponse, port: number): Promise<void> {
  if (!allowedHost(req.headers.host, port)) return send(res, 403, "このサーバーはローカルからのみ使えます。");
  const url = new URL(req.url ?? "/", `http://${HOST}:${port}`);
  const path = url.pathname;
  const isApi = path.startsWith("/api/") || req.method !== "GET";
  if (isApi && req.headers["x-wb"] !== "1") return send(res, 403, "X-WB ヘッダが必要です。");

  try {
    if (req.method === "GET" && path === "/") {
      return send(res, 200, renderList(sortForList(listTasks())), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && path === "/api/stamp") return send(res, 200, stamp());
    if (req.method === "GET" && path === "/api/tasks") {
      return send(res, 200, JSON.stringify(sortForList(listTasks())), "application/json; charset=utf-8");
    }
    const detail = /^\/t\/([0-9]{8}-[0-9a-f]{4})(\/status)?$/.exec(path);
    if (detail?.[1]) {
      const id = detail[1];
      if (req.method === "GET" && !detail[2]) {
        return send(res, 200, renderTask(loadTask(id)), "text/html; charset=utf-8");
      }
      if (req.method === "POST" && detail[2]) {
        const body = JSON.parse(await readBody(req)) as { status?: unknown };
        const status = parseStatus(String(body.status ?? ""));
        const task = loadTask(id);
        if (task.status !== status) {
          addProgress(task, { text: `画面から状態を ${status} に変更`, session: null, status });
        }
        return send(res, 200, "ok");
      }
    }
    return send(res, 404, "見つかりません。");
  } catch (error) {
    if (error instanceof WbError) return send(res, 400, error.message);
    if (error instanceof SyntaxError) return send(res, 400, "JSON の形式が違います。");
    throw error;
  }
}

export function startServer(port: number): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const actual = (server.address() as { port: number }).port;
      handle(req, res, actual).catch((error: unknown) => {
        console.error(error);
        if (!res.headersSent) send(res, 500, "サーバーでエラーが起きました。");
      });
    });
    server.once("error", reject);
    server.listen(port, HOST, () => {
      resolve({ server, port: (server.address() as { port: number }).port });
    });
  });
}
