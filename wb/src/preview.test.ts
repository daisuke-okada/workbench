import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { canPreview, listPreviews, startPreview, stopPreview, urlFromOutput } from "./preview.ts";
import { WbError } from "./task.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wb-preview-"));
  process.env.WB_HOME = home;
  return () => {
    for (const p of listPreviews()) stopPreview(p.project);
    rmSync(home, { recursive: true, force: true });
  };
});

function app(name: string, server: string): string {
  const dir = join(home, "apps", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, scripts: { start: "node server.mjs" } }));
  writeFileSync(join(dir, "server.mjs"), server);
  return `apps/${name}`;
}

const GOOD = `
import { createServer } from "node:http";
const port = Number(process.env.PORT);
createServer((req, res) => res.end("ok " + req.url)).listen(port, process.env.HOST, () => {
  console.log("開いてください: http://localhost:" + port + "/?setup=abc");
});
`;

test("npm start を PORT で起動し、アプリが出力した URL を開く。止められる", async () => {
  const project = app("good", GOOD);
  assert.ok(canPreview(project));
  const preview = await startPreview(project);
  assert.equal(preview.url, `http://127.0.0.1:${preview.port}/?setup=abc`);
  assert.equal(await fetch(preview.url).then((r) => r.text()), "ok /?setup=abc");
  assert.equal((await startPreview(project)).pid, preview.pid, "動いていれば同じものを返す");
  assert.deepEqual(listPreviews().map((p) => p.project), [project]);

  assert.ok(stopPreview(project));
  assert.deepEqual(listPreviews(), []);
});

test("PORT で応答しないアプリは止めて、理由と出力を見せる", async () => {
  const project = app("bad", `console.log("ポートは 9999 固定です"); process.exit(1);`);
  await assert.rejects(startPreview(project, 5_000), (error: unknown) => {
    assert.ok(error instanceof WbError);
    assert.match(error.message, /PORT/);
    assert.match(error.message, /ポートは 9999 固定です/);
    return true;
  });
  assert.deepEqual(listPreviews(), []);
});

test("npm start が無いプロジェクトは動かせない", () => {
  mkdirSync(join(home, "apps", "none"), { recursive: true });
  assert.equal(canPreview("apps/none"), false);
});

test("出力から、そのポートを開く URL を拾う", () => {
  assert.equal(urlFromOutput("  http://192.168.0.3:5000/\n  http://localhost:5000/?setup=x\n", 5000), "http://127.0.0.1:5000/?setup=x");
  assert.equal(urlFromOutput("http://localhost:5001/", 5000), null);
});
