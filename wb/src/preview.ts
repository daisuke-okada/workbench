import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { dataDir, projectDir } from "./paths.ts";
import { WbError } from "./task.ts";
import { nowIso } from "./time.ts";

/**
 * 「動かしてみる」: プロジェクトの npm start を、wb が選んだ PORT と HOST=127.0.0.1 で起動する。
 * 起動の決まりは雛形の src/start.test.ts が守る。決まりどおりに応答しなければ止めて、出力を見せる。
 */
export interface Preview {
  project: string;
  pid: number;
  port: number;
  /** 開く URL。アプリが出力した同じポートの URL(?setup=… などを含む)があればそれ、なければ / */
  url: string;
  startedAt: string;
}

const READY_TIMEOUT_MS = 20_000;

function previewsDir(): string {
  return join(dataDir(), "previews");
}

const slug = (project: string) => (project === "." ? "_workbench" : project.replaceAll("/", "__"));
const statePath = (project: string) => join(previewsDir(), `${slug(project)}.json`);
export const previewLogPath = (project: string) => join(previewsDir(), `${slug(project)}.log`);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** npm start があるプロジェクトだけ動かせる。 */
export function canPreview(project: string): boolean {
  const pkg = join(projectDir(project), "package.json");
  if (!existsSync(pkg)) return false;
  try {
    const scripts = (JSON.parse(readFileSync(pkg, "utf8")) as { scripts?: Record<string, unknown> }).scripts;
    return typeof scripts?.["start"] === "string";
  } catch {
    return false;
  }
}

export function listPreviews(): Preview[] {
  if (!existsSync(previewsDir())) return [];
  return readdirSync(previewsDir())
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(previewsDir(), f), "utf8")) as Preview)
    .filter((p) => alive(p.pid));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** node と同じ場所の npm を使う(画面から起動したときは PATH が通っていないことがある)。 */
function npmBin(): string {
  const beside = join(dirname(process.execPath), "npm");
  return existsSync(beside) ? beside : "npm";
}

function logTail(project: string, lines = 8): string {
  const path = previewLogPath(project);
  return existsSync(path) ? readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n") : "";
}

/** 出力の中の、このポートを開く URL(localhost / 127.0.0.1)。 */
export function urlFromOutput(output: string, port: number): string | null {
  const match = new RegExp(`https?://(?:localhost|127\\.0\\.0\\.1):${port}(?:/[^\\s"'<>]*)?`).exec(output);
  return match ? match[0].replace("localhost", "127.0.0.1") : null;
}

export function stopPreview(project: string): boolean {
  const path = statePath(project);
  if (!existsSync(path)) return false;
  const state = JSON.parse(readFileSync(path, "utf8")) as Preview;
  rmSync(path, { force: true });
  if (!alive(state.pid)) return false;
  try {
    process.kill(-state.pid, "SIGTERM");
  } catch {
    process.kill(state.pid, "SIGTERM");
  }
  return true;
}

export function stopAllPreviews(): void {
  for (const p of listPreviews()) stopPreview(p.project);
}

/** 動作確認のアプリの起動と停止。テストでは差し替える。 */
export interface Previewer {
  list(): Preview[];
  can(project: string): boolean;
  start(project: string): Promise<Preview>;
  stop(project: string): boolean;
}

export async function startPreview(project: string, timeoutMs = READY_TIMEOUT_MS): Promise<Preview> {
  const running = listPreviews().find((p) => p.project === project);
  if (running) return running;
  if (!canPreview(project)) throw new WbError("このプロジェクトには npm start がありません。");
  const port = await freePort();
  mkdirSync(previewsDir(), { recursive: true });
  const log = openSync(previewLogPath(project), "w");
  const child = spawn(npmBin(), ["start", "--silent"], {
    cwd: projectDir(project),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" },
    detached: true,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  child.unref();
  if (child.pid === undefined) throw new WbError("npm start を起動できませんでした。");
  const preview: Preview = { project, pid: child.pid, port, url: `http://127.0.0.1:${port}/`, startedAt: nowIso() };
  writeFileSync(statePath(project), JSON.stringify(preview));

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!alive(child.pid)) break;
    const ok = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);
    if (ok) {
      const url = urlFromOutput(readFileSync(previewLogPath(project), "utf8"), port) ?? preview.url;
      const ready = { ...preview, url };
      writeFileSync(statePath(project), JSON.stringify(ready));
      return ready;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  stopPreview(project);
  throw new WbError(
    `${Math.round(timeoutMs / 1000)}秒待っても PORT=${port} で応答しませんでした。npm start が環境変数 PORT で待ち受けているか確かめてください。\n${logTail(project)}`,
  );
}

export const defaultPreviewer: Previewer = { list: listPreviews, can: canPreview, start: (project) => startPreview(project), stop: stopPreview };
