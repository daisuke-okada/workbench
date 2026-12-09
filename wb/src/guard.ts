/**
 * 自走中(wb run の実働エージェント)に、あなたの確認なしにやってはいけない操作を止める。
 * PreToolUse(Bash)から呼ばれる。人が直接話しているセッションでは何もしない。
 */
const RULES: readonly { pattern: RegExp; what: string }[] = [
  { pattern: /\b(npm|pnpm|yarn|bun)\s+(install|i|add)\b(\s+-\S+)*\s+[^-\s]/, what: "依存パッケージの追加" },
  { pattern: /\b(pip3?|uv\s+pip)\s+install\b(\s+-(?!r\b)\S+)*\s+[^-\s]/, what: "依存パッケージの追加" },
  { pattern: /\buv\s+add\b|\bcargo\s+add\b|\bgem\s+install\b|\bgo\s+get\b/, what: "依存パッケージの追加" },
  { pattern: /\bbrew\s+(install|upgrade|tap)\b/, what: "ソフトウェアのインストール" },
  { pattern: /\bgh\s+repo\s+(create|delete|archive|rename)\b/, what: "リポジトリの作成・削除" },
  { pattern: /\bgh\s+repo\s+edit\b.*--visibility/, what: "リポジトリの公開範囲の変更" },
  { pattern: /\bgh\s+auth\b|\bclaude\s+(login|logout|setup-token)\b/, what: "ログイン" },
  { pattern: /\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b/, what: "パッケージの公開" },
  { pattern: /\bcurl\b.*(\s-X\s*(POST|PUT|PATCH|DELETE)\b|\s(-d|--data\S*|-F|--form\S*|-T|--upload-file)\b)/, what: "外部への送信" },
  { pattern: /\bwb\s+(task\s+edit|status)\b/, what: "タスクの目的・完了条件・状態の変更" },
  { pattern: /\bgit\s+config\b.*\buser\.(email|name)\b/, what: "コミットの作者の変更" },
  { pattern: /\bwget\b.*--post-(data|file)\b/, what: "外部への送信" },
];

export function needsYou(command: string): string | null {
  const flat = command.replace(/\\\n/g, " ");
  return RULES.find((r) => r.pattern.test(flat))?.what ?? null;
}

export function blockMessage(what: string): string {
  return (
    `workbench: 「${what}」は、自走中にはできません。あなたの確認が必要な操作です。\n` +
    'wb progress "<何のために、何をしたいか>" --status waiting で依頼して止まってください。'
  );
}
