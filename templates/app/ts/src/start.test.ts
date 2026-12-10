import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { test } from "node:test";

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

// wb の「動かしてみる」は npm start を PORT と HOST を付けて起動し、そのポートで応答するのを待つ。
// この決まりを破ると画面から動作確認できなくなるので、テストで守る。
test("npm start は PORT と HOST で待ち受け、開く URL を出力する", async () => {
  const port = await freePort();
  const child = spawn("npm", ["start", "--silent"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (c: Buffer) => (output += c.toString()));
  child.stderr.on("data", (c: Buffer) => (output += c.toString()));
  try {
    let status = 0;
    for (let i = 0; i < 100 && status === 0; i++) {
      status = await fetch(`http://127.0.0.1:${port}/`).then((r) => r.status, () => 0);
      if (status === 0) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(status, 200, `PORT=${port} で応答しませんでした。出力:\n${output}`);
    assert.match(output, new RegExp(`http://(127\\.0\\.0\\.1|localhost):${port}/`));
  } finally {
    if (child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
  }
});
