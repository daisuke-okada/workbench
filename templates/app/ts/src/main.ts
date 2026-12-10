import { createServer, type Server } from "node:http";

export function greet(name: string): string {
  return `こんにちは、${name}さん`;
}

export function createApp(): Server {
  return createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><title>{{NAME}}</title><p>${greet("{{NAME}}")}</p></html>`);
  });
}

// 起動の決まり(wb の「動かしてみる」がこの形で起動する): npm start で、PORT のポート・HOST(既定 127.0.0.1)で待ち受け、開く URL を出力する
if (import.meta.main) {
  const port = Number(process.env["PORT"] ?? 3000);
  const host = process.env["HOST"] ?? "127.0.0.1";
  const server = createApp().listen(port, host, () => {
    console.log(`http://${host}:${port}/`);
  });
  process.on("SIGTERM", () => server.close());
}
