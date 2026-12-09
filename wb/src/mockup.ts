import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { projectDir } from "./paths.ts";

/** プロジェクトの mockup/ に置いた画面の試作を、wb の画面から開けるようにする。 */
export const MOCKUP_DIR = "mockup";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function mockupRoot(project: string): string | null {
  const dir = join(projectDir(project), MOCKUP_DIR);
  return existsSync(dir) && statSync(dir).isDirectory() ? realpathSync(dir) : null;
}

/** mockup/ の中の HTML ファイル(mockup/ からの相対パス、index.html を先頭に)。 */
export function listMockups(project: string): string[] {
  const root = mockupRoot(project);
  if (!root) return [];
  const found = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".html") && !f.split(sep).some((part) => part.startsWith(".") || part === "node_modules"))
    .map((f) => f.split(sep).join("/"))
    .sort();
  return [...found.filter((f) => f === "index.html"), ...found.filter((f) => f !== "index.html")];
}

/** mockup/ の中のファイルを読む。外を指すパス(.. やリンク)と知らない種類は null。 */
export function readMockupFile(project: string, path: string): { body: Buffer; type: string } | null {
  const root = mockupRoot(project);
  const type = TYPES[extname(path).toLowerCase()];
  if (!root || !type) return null;
  const target = resolve(root, path);
  if (!existsSync(target)) return null;
  const real = realpathSync(target);
  const rel = relative(root, real);
  if (rel === "" || rel.startsWith("..") || rel.startsWith(sep) || !statSync(real).isFile()) return null;
  return { body: readFileSync(real), type };
}
