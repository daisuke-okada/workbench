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
wb task edit <ID> --done "..."                        # 人が目的・完了条件を変える
wb run <ID> [--message "..."]                         # 自走させる / 返事を渡して再開
```

- **SessionStart フック**: `~/dev` の中のセッションを記録し、`wb` の使い方と、紐づくタスクの目的・最近の進捗をエージェントに渡します。
- **Stop フック**: ファイルを変更したのにタスクに紐づいていない、または変更のあとに進捗を書いていないときは、作業を終えさせません(3回続けたら止めるのをやめて知らせます)。ファイルを変えていない質問だけのセッションは止めません。
- 記録は `~/dev/.workbench/tasks/<ID>.md`(人が読める Markdown)と `sessions/<ID>.json` です。個人的な内容なので git の管理外です。
- 実行は Node 22.18 以上の型除去で、ビルドは不要です。

- `wb serve` は 127.0.0.1 にだけ公開し、ローカル以外の Host と、X-WB ヘッダの無い書き込みを拒否します。

### 自走(wb run)

`wb run <ID>` で、タスクを「あなたの番」になるまで止まらずに進めさせます。返事は `wb run <ID> --message "..."` で渡すと、同じセッションの続きから再開します。

画面(`wb serve`)からも同じことができます。「新しいプロジェクト」で雛形(アプリ: TypeScript、学習: Lean、調べ物・学習ノート: Claude Docs)からプロジェクトを作り、「新しいタスク」で作ってすぐ自走させ、詳細画面の返事欄から再開し、「止める」で止めます。自走の様子は画面に自動で流れます。一覧のカードには自走の経過時間と最新の1行が出て、カードから返事・自走・止める・自走中への指示(次の区切りで伝える/止めてすぐ伝える)・確認待ちの完了ができます。npm start があるプロジェクトは、カードの「動かしてみる」でアプリを起動して新しいタブで開けます(wb が空いているポートを PORT に、HOST=127.0.0.1 を渡す。この決まりはアプリの雛形の `src/start.test.ts` が守る)。タスクを完了にしたとき、自走させるとき、画面を閉じたときに止まります。プロジェクトの `mockup/` に置いた HTML は、タスクの詳細画面にそのまま埋め込まれて操作できます(別ポート=別オリジンから配信するので、wb の API には触れません)。横のコメント欄で「場所を指す」を押してモックアップの中をクリックすると、その場所へのコメントになります。コメントは進捗に残り、次に再開するときに実働エージェントへまとめて渡されます。

- **実働エージェント**(`claude -p`): 止まるには `wb progress --status waiting`(あなたへの質問)か `--status review`(完了の確認)で宣言が要ります。宣言せずに止まろうとすると Stop フックが差し戻します。
- **監視エージェント**(読み取り専用の `claude -p`): 宣言があったときだけ呼ばれ、本当にあなたにしか決められないことか、完了条件を本当に満たしたかを審査します。認めなければ指示つきで差し戻します。
- **上限**: 差し戻し3回、または180分で止めてあなたに回します。自走は別のプロジェクトなら同時に3つまで並列に動きます。同じプロジェクトのタスクと上限を超えた分は順番待ちに並び、空いたら自動で始まります。Claude の利用上限で止まったら、再試行せず返事待ちにして知らせます。
- **あなたに回す操作**: 依存パッケージの追加、リポジトリの作成・削除・公開範囲の変更、ログイン、パッケージの公開、外部への送信は、自走中は PreToolUse フックが止めます。push は自走中でも許可しています(GitHub ガードは効いたままです)。
- **課金**: claude は必ずサブスクリプションのログインで動かします。`ANTHROPIC_API_KEY` などの従量課金の環境変数を外して起動し、`--bare` は使いません(どちらもテストで確認しています)。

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
| `app/ts` | アプリ開発(TypeScript、Node 22 でビルド不要) | 実装する | `./verify` = 型チェック(厳しい tsconfig)+ テスト。Stop フックで作業の終わりに必ず実行 |
| `learn/lean` | Lean 4 の学習 | 課題(`tasks/`)とチェック(`tests/`)を書く。実装はしない | `src/` の編集を設定で禁止。`./verify` = `lake build` + `sorry` 禁止 |
| `learn/docs` | 調べ物・学習ノート | 調べて、テーマごとに Claude Docs のドキュメントに書く。リンクは進捗に残し、画面に「ドキュメントを開く」が出る。コメントは再開時に読んで直す | 自走には Claude Docs の読み書きだけを許可(消す・書き出すは渡さない。テストで守る) |

学習用の雛形は Stop フックを使いません。`src/` は自分が書いている途中のことがあり、エージェントには直せないためです。

どの雛形も、コミットの作者を GitHub の noreply アドレス(`kit/git-identity`)にして作ります。pre-commit フックは、noreply 以外の作者のコミットを止めます(全体設定が個人のアドレスでも、公開リポジトリに載せないため)。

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
