# workbench

個人の開発と学習のプロジェクトをまとめる親ディレクトリです。AI エージェント(Claude Code)の動きを、ここ1か所から揃えます。

> エージェントに守らせたいことは文章で頼まず、仕組みで強制する。

ルールファイルを書き足すのは最後の手段です。まず、型、lint、テスト、検証で、間違いを書けなくするか、書いたらすぐ分かるようにします。

## 構成

```
~/dev/
├── CLAUDE.md          指摘をガードレールに変える手順(これだけ)
├── verify             workbench 自体の verify(wb、GitHub ガード、shellcheck)
├── wb/                タスクとセッションの目的・進捗を記録する wb コマンド(TypeScript)
├── .workbench/        stop-hook(追跡)、tasks/ と sessions/(記録。git 管理外)
├── kit/               全プロジェクト共有の決定的ツール
│   ├── verify/        ./verify の共通部品
│   ├── tsconfig/      TypeScript の共通設定(strict、erasableSyntaxOnly)
│   └── githooks/      pre-commit(gitleaks によるシークレット検知)
├── claude/            ~/.claude にリンクする Claude Code の個人設定
│   ├── settings.json  SessionStart / Stop フック、GitHub ガード、権限
│   ├── hooks/         Stop フック、GitHub ガード
│   └── skills/        guardrail skill
├── templates/         プロジェクトの雛形
│   └── learn/         学習用(_common + 言語ごと)
├── scripts/
│   ├── new            雛形から新しいプロジェクトを作る
│   └── selftest       全雛形が verify を通るか確かめる(CI でも実行)
├── apps/              開発プロジェクト(それぞれ別リポジトリ。ここでは無視)
└── learn/             学習プロジェクト(同上)
```

## 3つの柱

1. **`./verify` 契約**: どのプロジェクトも、ルートに実行可能な `./verify` を持ちます。エージェントも人も CI も、これが通るかで「完成したか」を判定します。
2. **Stop フック**: `.workbench/stop-hook` を持つプロジェクトでは、エージェントが作業を終える前に `./verify` が自動で走ります。失敗すると終われません(同じセッションで3回続けて失敗したら止めるのをやめ、報告させます)。
3. **guardrail 手順**: 指摘した間違いは、設計 → lint → テスト → 文章の順で、仕組みに変えます。`/guardrail` skill でも呼び出せます。

## タスクとセッションの記録(wb)

子セッションごとの「目的」と「進捗」を、フックで漏れなく記録します。単位はセッションではなくタスクです(1つのタスクが複数のセッションにまたがるため)。

```bash
wb ls                     # 返事待ち → 確認待ち → 進行中 → 未着手 の順に一覧
wb show <ID>              # 目的、完了条件、進捗ログ
wb serve                  # ブラウザの画面 http://127.0.0.1:4646(一覧・詳細・状態変更、自動更新)
wb task new --title "..." --goal "..." --done "..."   # エージェントが登録
wb progress "..." [--status waiting|review|done]      # エージェントが進捗を書く
```

- **SessionStart フック**: `~/dev` の中のセッションを記録し、`wb` の使い方と、紐づくタスクの目的・最近の進捗をエージェントに渡します。
- **Stop フック**: ファイルを変更したのにタスクに紐づいていない、または変更のあとに進捗を書いていないときは、作業を終えさせません(3回続けたら止めるのをやめて知らせます)。ファイルを変えていない質問だけのセッションは止めません。
- 記録は `~/dev/.workbench/tasks/<ID>.md`(人が読める Markdown)と `sessions/<ID>.json` です。個人的な内容なので git の管理外です。
- 実行は Node 22.18 以上の型除去で、ビルドは不要です。

- `wb serve` は 127.0.0.1 にだけ公開し、ローカル以外の Host と、X-WB ヘッダの無い書き込みを拒否します。

今後、画面の入力欄からヘッドレスの `claude -p` でセッションを動かす機能を足します。API の従量課金にならないよう、起動時は必ず `ANTHROPIC_API_KEY` を外します。

## GitHub ガード

エージェントが GitHub で触ってよい範囲を、PreToolUse フック(`claude/hooks/guard-github.py`)で機械的に制限します。

| 対象 | 読み取り | 書き込み |
| --- | --- | --- |
| 自分のアカウント(`github-allowed-owners`) | 可 | 可 |
| 所属している organization | 不可 | 不可 |
| 他人のアカウント・その他の organization | 可 | 不可 |

- `gh org`、`--org`、`gh api` の organization 系エンドポイント、所属 organization の名前を含む `gh` / `git` コマンドは、対象を問わず止めます。
- 所属 organization の一覧は `claude/hooks/refresh-github-orgs` が `gh api user/orgs` から `github-blocked-owners.local` に書き出します。organization 名を公開しないため、このファイルは git の管理外です。一覧が無いときは、判定できないので止める側に倒します。
- 判定は `claude/hooks/test-guard-github` でテストし、CI でも実行します。
- このフックが見るのは Claude の Bash ツールだけです。より確実にするなら、GitHub のトークン自体を自分のリポジトリだけに権限を絞ったもの(fine-grained token)にします。

## 雛形

| 種類 | 用途 | エージェントの役割 | 仕組みで強制すること |
| --- | --- | --- | --- |
| `learn/lean` | Lean 4 の学習 | 課題(`tasks/`)とチェック(`tests/`)を書く。実装はしない | `src/` の編集を設定で禁止。`./verify` = `lake build` + `sorry` 禁止 |

学習用の雛形は Stop フックを使いません。`src/` は自分が書いている途中のことがあり、エージェントには直せないためです。

開発用(`app`)の雛形は、最初の開発プロジェクトを作るときに追加します。

## セットアップ

```bash
git clone https://github.com/daisuke-okada/workbench ~/dev
~/dev/claude/install.sh                 # ~/.claude に設定をリンク(既存ファイルは退避)、所属 org の一覧を作成
git -C ~/dev config core.hooksPath kit/githooks
brew install gitleaks elan-init && elan default stable
```

## 使い方

```bash
~/dev/scripts/new learn/lean lean-basics   # ~/dev/learn/lean-basics を作る
cd ~/dev/learn/lean-basics && ./verify
```

## 設計上の判断

- **kit はプロジェクトにコピーする**: 各プロジェクトは別リポジトリで、単体で clone しても CI が動く必要があるため、`kit/verify/lib.sh` は `.workbench/verify-lib.sh` にコピーします。kit を更新したときの反映は、必要になったら同期スクリプトを足します。
- **`.claude/settings.json` は親から引き継がれない**: そのため、`src/` の編集禁止などのプロジェクト設定は雛形に入れておき、`scripts/new` でコピーします。
- **編集禁止は Claude の編集ツールが対象**: シェルコマンド経由の書き込みまでは止められません。

## ライセンス

MIT
