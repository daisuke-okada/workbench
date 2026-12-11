import { STATUS_LABEL, STATUSES, type Status, type Task } from "./task.ts";
import { ago } from "./time.ts";

/** HTML に埋め込む文字列は、必ずここを通す。 */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** テンプレートの埋め込み値を自動でエスケープする。生の HTML は raw() で包んだものだけ。 */
class Raw {
  readonly html: string;
  constructor(html: string) {
    this.html = html;
  }
}
export const raw = (html: string): Raw => new Raw(html);
type Value = string | number | Raw | readonly Raw[] | null | undefined;

export function html(strings: TemplateStringsArray, ...values: Value[]): Raw {
  let out = strings[0] ?? "";
  values.forEach((value, i) => {
    if (value instanceof Raw) out += value.html;
    else if (Array.isArray(value)) out += value.map((v: Raw) => v.html).join("");
    else if (value !== null && value !== undefined) out += escapeHtml(String(value));
    out += strings[i + 1] ?? "";
  });
  return new Raw(out);
}

const STYLE = `
:root { color-scheme: light dark; --bg:#f7f7f5; --card:#fff; --ink:#1d1d1b; --quiet:#6b6b66; --line:#e4e3de;
  --waiting:#c2410c; --review:#1d4ed8; --doing:#15803d; --todo:#6b6b66; --done:#9a9a94; }
@media (prefers-color-scheme: dark) { :root { --bg:#161615; --card:#1f1f1d; --ink:#ececea; --quiet:#a3a39d; --line:#333330;
  --waiting:#fb923c; --review:#60a5fa; --doing:#4ade80; --todo:#a3a39d; --done:#6b6b66; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif; }
main { max-width: 920px; margin: 0 auto; padding: 32px 20px 64px; }
header { display:flex; align-items:baseline; justify-content:space-between; gap:16px; margin-bottom:24px; }
h1 { font-size:20px; margin:0; } h2 { font-size:14px; color:var(--quiet); margin:28px 0 8px; font-weight:600; }
a { color:inherit; } .quiet { color:var(--quiet); font-size:13px; }
.card { display:block; background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px 16px; margin:8px 0; }
.card a.title { color:var(--ink); text-decoration:none; } .card a.title:hover { text-decoration:underline; }
form.inline { display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:10px; }
form.inline input[type=text] { flex:1 1 100%; }
.cardactions { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.cardactions form.inline { flex:1; }
.row { display:flex; gap:10px; align-items:baseline; flex-wrap:wrap; }
.title { font-weight:600; } .docs { margin-top:6px; font-size:14px; } .last { margin-top:4px; }
.badge { font-size:12px; font-weight:600; padding:1px 8px; border-radius:999px; border:1px solid currentColor; white-space:nowrap; }
.s-waiting { color:var(--waiting); } .s-review { color:var(--review); } .s-doing { color:var(--doing); }
.s-todo { color:var(--todo); } .s-done { color:var(--done); }
.attention { border-left:4px solid var(--waiting); } .attention.review { border-left-color:var(--review); }
section.block { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; margin:12px 0; }
section.block h3 { margin:0 0 6px; font-size:13px; color:var(--quiet); }
.pre { white-space:pre-wrap; margin:0; }
ol.log { list-style:none; padding:0; margin:0; } ol.log li { padding:8px 0; border-top:1px solid var(--line); }
ol.log li:first-child { border-top:0; }
form.status { display:flex; gap:6px; flex-wrap:wrap; }
form.status button { font:inherit; font-size:13px; padding:4px 10px; border-radius:6px; border:1px solid var(--line); background:var(--bg); color:var(--ink); cursor:pointer; }
form.status button[aria-pressed="true"] { border-color:currentColor; font-weight:600; }
.empty { color:var(--quiet); padding:24px 0; }
form.stack { display:grid; gap:10px; margin-top:8px; }
form.stack label { display:grid; gap:4px; font-size:13px; color:var(--quiet); }
form.stack label.check { display:flex; align-items:center; gap:6px; }
input[type=text], textarea, select { font:inherit; color:var(--ink); background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:6px 8px; }
textarea { min-height:72px; resize:vertical; }
.actions { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
button.primary { font:inherit; font-size:14px; font-weight:600; padding:6px 14px; border-radius:6px; border:1px solid var(--review); background:var(--review); color:#fff; cursor:pointer; }
button.quietbtn { font:inherit; font-size:13px; padding:5px 12px; border-radius:6px; border:1px solid var(--line); background:var(--bg); color:var(--ink); cursor:pointer; }
button:disabled { opacity:.5; cursor:default; }
.running { color:var(--doing); font-weight:600; }
.mockup-wrap { display:grid; grid-template-columns:minmax(0,3fr) minmax(240px,2fr); gap:16px; align-items:start; }
.mockup-side { position:sticky; top:12px; }
@media (max-width: 760px) { .mockup-wrap { grid-template-columns:1fr; } .mockup-side { position:static; } }
ul.pending { margin:4px 0 0; padding-left:20px; font-size:13px; }
iframe.mockup { display:block; width:100%; height:760px; border:1px solid var(--line); border-radius:8px; background:#fff; margin:4px 0 8px; }
pre.runlog { background:var(--bg); border:1px solid var(--line); border-radius:6px; padding:10px; font-size:12px; line-height:1.5; white-space:pre-wrap; max-height:320px; overflow:auto; margin:8px 0 0; }
details.new { margin: 0 0 8px; } details.new summary { cursor:pointer; font-weight:600; }
`;

/** 記録が変わったら自動で再読み込みする(3秒ごとに /api/stamp を確認)。 */
const LIVE = `
let stamp = null;
async function poll() {
  try {
    const r = await fetch('/api/stamp', { headers: { 'X-WB': '1' } });
    const s = await r.text();
    const typing = [...document.querySelectorAll('input[type=text], textarea')].some((el) => el.value.trim() !== '');
    if (stamp !== null && s !== stamp && !typing) location.reload();
    if (!typing) stamp = s;
  } catch {}
  setTimeout(poll, 3000);
}
poll();
for (const sel of document.querySelectorAll('[data-new-project]')) {
  const fields = sel.form.querySelector('[data-new-fields]');
  const sync = () => {
    const on = sel.value === '__new__';
    fields.hidden = !on;
    fields.querySelector('input[name=newName]').required = on;
  };
  sel.addEventListener('change', sync);
  sync();
}
for (const f of document.querySelectorAll('form[data-post]')) {
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const el of f.elements) {
      if (el.name) body[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    }
    const via = e.submitter && e.submitter.dataset.post ? e.submitter : f;
    if (e.submitter && 'interrupt' in e.submitter.dataset) body.interrupt = true;
    if (e.submitter && 'needsText' in e.submitter.dataset && !String(body.message || '').trim()) {
      alert('指示を書いてください。');
      return;
    }
    // 動かしてみる: ポップアップを止められないよう、押した瞬間にタブを開いておき、起動したら URL を入れる
    const win = e.submitter && 'open' in e.submitter.dataset ? window.open('', '_blank') : null;
    if (win) win.document.write('<p style="font-family:sans-serif">起動しています…</p>');
    const buttons = f.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    const r = await fetch(via.dataset.post, {
      method: 'POST', headers: { 'X-WB': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) { if (win) win.close(); alert(await r.text()); buttons.forEach((b) => { b.disabled = false; }); return; }
    const data = await r.json().catch(() => ({}));
    if (win && data.url) win.location.href = data.url;
    if (data.result === 'queued') alert('今は始められないので、順番待ちに並べました。空いたら自動で始まります。');
    if (data.redirect) location.href = data.redirect; else location.reload();
  });
}
const frame = document.querySelector('iframe.mockup');
const commentForm = document.querySelector('form[data-comment]');
if (frame && commentForm) {
  const origin = new URL(frame.src).origin;
  const label = commentForm.querySelector('[data-target-label]');
  const pick = commentForm.querySelector('[data-pick]');
  const initial = label.textContent;
  pick.addEventListener('click', () => {
    frame.contentWindow.postMessage({ wb: 'pick' }, origin);
    label.textContent = 'モックアップの中で、コメントしたい場所をクリックしてください';
  });
  addEventListener('message', (e) => {
    if (e.origin !== origin || !e.data || e.data.wb !== 'picked') return;
    commentForm.elements.target.value = String(e.data.target || '');
    commentForm.elements.file.value = String(e.data.file || commentForm.elements.file.value);
    label.textContent = '対象: ' + commentForm.elements.file.value + ' の ' + commentForm.elements.target.value;
    commentForm.elements.text.focus();
  });
  frame.addEventListener('load', () => {
    if (!commentForm.elements.target.value) label.textContent = initial;
  });
}
for (const b of document.querySelectorAll('[data-status]')) {
  b.addEventListener('click', async () => {
    const r = await fetch(location.pathname + '/status', {
      method: 'POST', headers: { 'X-WB': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: b.dataset.status }),
    });
    if (r.ok) location.reload(); else alert(await r.text());
  });
}
`;

function page(title: string, body: Raw): string {
  return html`<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${raw(STYLE)}</style></head>
<body><main>${body}</main><script>${raw(LIVE)}</script></body></html>`.html;
}

export function projectLabel(project: string): string {
  return project === "." ? "workbench" : project;
}

function badge(status: Status): Raw {
  return html`<span class="badge s-${status}">${STATUS_LABEL[status]}</span>`;
}

export interface ListView {
  projects: readonly string[];
  templates: readonly string[];
  /** 自走中のタスク(始めた時刻と、自走の記録の最新1行) */
  runs: readonly { task: string; startedAt: string; last: string }[];
  /** 順番待ちのタスク(並んだ順) */
  queued: readonly string[];
  /** 「動かしてみる」で動いているアプリ(プロジェクトごと) */
  previews: readonly { project: string; url: string }[];
  /** npm start があり、「動かしてみる」ができるプロジェクト */
  previewable: readonly string[];
  /** 作ったばかりのプロジェクト。新しいタスクの欄で選んだ状態にする */
  selected?: string | null;
}

const TEMPLATE_LABEL: Record<string, string> = {
  "app/ts": "アプリ(TypeScript)",
  "learn/lean": "学習(Lean)",
  "learn/docs": "調べ物・学習ノート(Claude Docs)",
};

export interface TaskView {
  /** このタスクが自走中 */
  running: boolean;
  /** このタスクが順番待ち */
  queued: boolean;
  /** 「動かしてみる」で動いているこのプロジェクトのアプリ */
  preview: { url: string } | null;
  /** npm start があり、「動かしてみる」ができる */
  previewable: boolean;
  log: string;
  /** プロジェクトの mockup/ にある HTML(mockup/ からの相対パス)と、それを配信する URL の頭 */
  mockups: { base: string; files: readonly string[] } | null;
  /** 次の自走で渡す、画面からのコメント */
  pending: readonly string[];
}

type RunInfo = ListView["runs"][number];

/** 進捗に書かれた Claude Docs などのリンク(新しい順、重複なし)。調べ物や学習ノートの置き場所。 */
export function docLinks(task: Task): string[] {
  const found: string[] = [];
  for (const entry of [...task.log].reverse()) {
    for (const m of entry.text.matchAll(/https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g)) {
      if (!found.includes(m[0])) found.push(m[0]);
    }
  }
  return found;
}

function docLinksRow(task: Task, limit: number): Raw | null {
  const links = docLinks(task).slice(0, limit);
  if (links.length === 0) return null;
  return html`<div class="row docs">${links.map(
    (url, i) => html`<a href="${url}" target="_blank" rel="noopener">${links.length > 1 ? `ドキュメント${i + 1}を開く` : "ドキュメントを開く"}</a>`,
  )}</div>`;
}

function elapsed(startedAt: string, now: Date): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(startedAt)) / 60_000));
  return minutes < 60 ? `${minutes}分` : `${Math.floor(minutes / 60)}時間${minutes % 60}分`;
}

/** 一覧のカードから出せる操作。状態ごとに変える。 */
/** 「動かしてみる」のボタン。動いていれば、開くリンクと止めるボタン。 */
function previewControls(task: Task, preview: { url: string } | null | undefined, previewable: boolean): Raw | null {
  if (preview) {
    return html`<span class="running">動作中</span><a href="${preview.url}" target="_blank" rel="noopener">開く</a>
  <button class="quietbtn" type="submit" data-post="/t/${task.id}/unpreview">アプリを止める</button>`;
  }
  return previewable ? html`<button class="quietbtn" type="submit" data-post="/t/${task.id}/preview" data-open>動かしてみる</button>` : null;
}

function cardActions(task: Task, run: RunInfo | undefined, queued: boolean, preview: { url: string } | undefined, previewable: boolean): Raw | null {
  const id = task.id;
  if (run) {
    return html`<form class="inline" data-post="/t/${id}/note">
  <input type="text" name="message" placeholder="自走中への指示">
  <button class="quietbtn" type="submit" data-needs-text>次の区切りで伝える</button>
  <button class="quietbtn" type="submit" data-post="/t/${id}/run" data-interrupt data-needs-text>止めてすぐ伝える</button>
  <button class="quietbtn" type="submit" data-post="/t/${id}/stop">止める</button>
</form>`;
  }
  if (queued) {
    return html`<form class="inline" data-post="/t/${id}/unqueue"><span class="quiet">空いたら自動で始まります。</span>
  <button class="quietbtn" type="submit">順番待ちをやめる</button></form>`;
  }
  if (task.status === "done") return null;
  const yourTurn = task.status === "waiting" || task.status === "review";
  return html`<div class="cardactions"><form class="inline" data-post="/t/${id}/run">
  <input type="text" name="message" placeholder="${yourTurn ? "返事や指示(空なら「続けて」)" : "指示(任意)"}">
  <button class="primary" type="submit">${yourTurn ? "返事して再開" : "自走させる"}</button>
  ${previewControls(task, preview, previewable)}
</form>${task.status === "review"
    ? html`<form class="inline" data-post="/t/${id}/status"><input type="hidden" name="status" value="done"><button class="quietbtn" type="submit">完了にする</button></form>`
    : null}</div>`;
}

function card(task: Task, now: Date, run: RunInfo | undefined, queued: boolean, view: ListView): Raw {
  const last = task.log.at(-1);
  const attention = !run && (task.status === "waiting" || task.status === "review");
  const mark = run
    ? html`<span class="running">自走中 ${elapsed(run.startedAt, now)}</span>`
    : queued ? html`<span class="running">順番待ち</span>` : null;
  const line = run?.last || last?.text;
  return html`<div class="card${attention ? raw(` attention ${task.status}`) : ""}">
  <div class="row">${badge(task.status)}${mark}<a class="title" href="/t/${task.id}">${task.title}</a>
    <span class="quiet">${projectLabel(task.project)} · ${ago(task.updated, now)}</span></div>
  ${line ? html`<div class="last quiet">${line}</div>` : null}
  ${docLinksRow(task, 3)}
  ${cardActions(task, run, queued, view.previews.find((p) => p.project === task.project), view.previewable.includes(task.project))}
</div>`;
}

const GROUPS: readonly { title: string; statuses: readonly Status[] }[] = [
  { title: "あなたの番(返事待ち・確認待ち)", statuses: ["waiting", "review"] },
  { title: "進行中", statuses: ["doing"] },
  { title: "未着手", statuses: ["todo"] },
  { title: "完了", statuses: ["done"] },
];

/** プロジェクト欄で「新しく作る」を表す値。実在のプロジェクト名とは重ならない(名前は英小文字で始まる)。 */
export const NEW_PROJECT = "__new__";

export function projectOptionLabel(project: string): string {
  return project === "." ? "workbench 自体(この仕組みの改修)" : project;
}

function newTaskForm(view: ListView): Raw {
  const preselected = view.selected && view.projects.includes(view.selected) ? view.selected : null;
  const options = view.projects.map(
    (p) => html`<option value="${p}"${p === preselected ? raw(" selected") : null}>${projectOptionLabel(p)}</option>`,
  );
  const kinds = view.templates.map((t) => html`<option value="${t}">${TEMPLATE_LABEL[t] ?? t}</option>`);
  return html`<section class="block"><h3>新しいタスク</h3><form class="stack" data-post="/tasks">
  <label>プロジェクト(どこで作業するか)<select name="project" required data-new-project>
    <option value=""${preselected ? null : raw(" selected")} disabled>選んでください</option>
    <option value="${NEW_PROJECT}">＋ 新しいプロジェクトを作る</option>
    ${options}
  </select></label>
  <div class="stack" data-new-fields hidden>
    <label>新しいプロジェクトの名前(英小文字・数字・ハイフン)<input type="text" name="newName" pattern="[a-z][a-z0-9-]*" placeholder="例: kazoku-todo"></label>
    <label>雛形<select name="newKind">${kinds}</select></label>
  </div>
  <label>題<input type="text" name="title" required placeholder="例: 家族で共有する todo アプリ"></label>
  <label>目的<input type="text" name="goal" required placeholder="何のためにやるか"></label>
  <label>完了条件<input type="text" name="done" required placeholder="どうなったら完了か(確かめられる形で)"></label>
  <div class="actions"><label class="check"><input type="checkbox" name="run"> 作ったらすぐ自走させる(空いていなければ順番待ち)</label>
  <button class="primary" type="submit">作る</button></div>
</form></section>`;
}

export function renderList(tasks: Task[], now: Date = new Date(), view: ListView = { projects: [], templates: [], runs: [], queued: [], previews: [], previewable: [] }): string {
  const runOf = (t: Task) => view.runs.find((r) => r.task === t.id);
  const isQueued = (t: Task) => view.queued.includes(t.id);
  const active = tasks.filter((t) => runOf(t) || isQueued(t));
  const rest = tasks.filter((t) => !active.includes(t));
  const sections = [
    { title: "自走中・順番待ち", items: active },
    ...GROUPS.map((g) => ({ title: g.title, items: rest.filter((t) => g.statuses.includes(t.status)) })),
  ];
  const groups = sections
    .filter((g) => g.items.length > 0)
    .map((g) => html`<h2>${g.title}(${g.items.length})</h2>${g.items.map((t) => card(t, now, runOf(t), isQueued(t), view))}`);
  return page(
    "workbench",
    html`<header><h1>workbench</h1><span class="quiet">${tasks.length} 件のタスク</span></header>
${newTaskForm(view)}
${groups.length ? groups : html`<p class="empty">タスクはまだありません。セッションでファイルを変更すると、エージェントが登録します。</p>`}`,
  );
}

function commentForm(task: Task, file: string, pending: readonly string[]): Raw {
  return html`<form class="stack comment" data-post="/t/${task.id}/comment" data-comment>
  <input type="hidden" name="file" value="${file}"><input type="hidden" name="target" value="">
  <div class="actions"><button type="button" class="quietbtn" data-pick>場所を指す</button>
  <span class="quiet" data-target-label>モックアップの中をクリックすると、その場所へのコメントになります(指さなければ全体へのコメント)</span></div>
  <textarea name="text" required placeholder="モックアップへのコメント(何度でも。次に再開するときにまとめて渡します)"></textarea>
  <div class="actions"><button class="primary" type="submit">コメントする</button></div>
</form>
${pending.length ? html`<p class="quiet">次に再開するときに渡すコメント(${pending.length}件)</p><ul class="pending">${pending.map((p) => html`<li>${p.replace(/^- /, "")}</li>`)}</ul>` : null}`;
}

function mockupSection(task: Task, mockups: TaskView["mockups"], pending: readonly string[]): Raw | null {
  const first = mockups?.files[0];
  if (!mockups || !first) return null;
  const href = (file: string) => mockups.base + file.split("/").map(encodeURIComponent).join("/");
  const links = mockups.files.map((f) => html`<a href="${href(f)}" target="mockup">${f}</a>`);
  return html`<section class="block"><h3>モックアップ</h3>
<div class="mockup-wrap"><div>
<iframe class="mockup" name="mockup" src="${href(first)}" sandbox="allow-scripts allow-same-origin allow-forms allow-modals" title="モックアップ"></iframe>
<div class="actions quiet">${mockups.files.length > 1 ? links : null}<a href="${href(first)}" target="_blank" rel="noopener">別のタブで開く</a></div>
</div><div class="mockup-side">${commentForm(task, first, pending)}</div></div></section>`;
}

function runSection(task: Task, view: TaskView): Raw {
  const log = view.log ? html`<pre class="runlog">${view.log}</pre>` : null;
  if (view.running) {
    return html`<section class="block"><h3>自走</h3>
<div class="actions"><span class="running">自走中です。あなたの番になったら通知します。</span>
<form data-post="/t/${task.id}/stop"><button class="quietbtn" type="submit">止める</button></form></div>
<form class="inline" data-post="/t/${task.id}/note">
  <input type="text" name="message" required placeholder="自走中への指示">
  <button class="quietbtn" type="submit">次の区切りで伝える</button>
  <button class="quietbtn" type="submit" data-post="/t/${task.id}/run" data-interrupt>止めてすぐ伝える</button>
</form>${log}</section>`;
  }
  if (view.queued) {
    return html`<section class="block"><h3>自走</h3>
<form class="inline" data-post="/t/${task.id}/unqueue"><span class="running">順番待ちです。空いたら自動で始まります。</span>
<button class="quietbtn" type="submit">順番待ちをやめる</button></form>${log}</section>`;
  }
  if (task.status === "done") return html`<section class="block"><h3>自走</h3><p class="quiet">完了したタスクです。</p></section>`;
  const yourTurn = task.status === "waiting" || task.status === "review";
  const hasComments = view.pending.length > 0;
  const placeholder = yourTurn
    ? (hasComments ? `返事や指示(空でも、コメント${view.pending.length}件を渡して再開します)` : "返事や指示を書いてください")
    : "追加の指示(任意)";
  return html`<section class="block"><h3>${yourTurn ? "返事して再開" : "自走させる"}</h3>
<form class="stack" data-post="/t/${task.id}/run">
  <textarea name="message" placeholder="${placeholder}"${yourTurn && !hasComments ? raw(" required") : null}></textarea>
  <div class="actions"><button class="primary" type="submit">${yourTurn ? "返事して再開" : "自走させる"}</button>
  ${previewControls(task, view.preview, view.previewable)}</div>
</form>${log ? html`<details><summary class="quiet">前回の自走の記録</summary>${log}</details>` : null}</section>`;
}

export function renderTask(task: Task, now: Date = new Date(), view: TaskView = { running: false, queued: false, log: "", mockups: null, pending: [], preview: null, previewable: false }): string {
  const buttons = STATUSES.map(
    (s) => html`<button type="button" data-status="${s}" aria-pressed="${s === task.status ? "true" : "false"}" class="s-${s}">${STATUS_LABEL[s]}</button>`,
  );
  const log = [...task.log].reverse().map(
    (e) => html`<li><div class="row"><span class="quiet">${e.at.slice(0, 16).replace("T", " ")}</span>
      ${e.status ? badge(e.status) : null}<span class="quiet">${e.session ? e.session.slice(0, 8) : ""}</span></div>
      <div>${e.text}</div></li>`,
  );
  return page(
    `${task.title} · workbench`,
    html`<header><h1>${task.title}</h1><a class="quiet" href="/">一覧へ</a></header>
<div class="row">${badge(task.status)}<span class="quiet">${projectLabel(task.project)} · ${task.id} · 更新 ${ago(task.updated, now)}</span></div>
${docLinksRow(task, 10)}
${runSection(task, view)}
${mockupSection(task, view.mockups, view.pending)}
<section class="block"><h3>目的</h3><p class="pre">${task.goal}</p></section>
<section class="block"><h3>完了条件</h3><p class="pre">${task.done}</p></section>
<section class="block"><h3>状態を変える</h3><form class="status">${buttons}</form></section>
<section class="block"><h3>進捗(新しい順)</h3><ol class="log">${log}</ol></section>
<p class="quiet">セッション: ${task.sessions.join(", ") || "なし"}</p>`,
  );
}
