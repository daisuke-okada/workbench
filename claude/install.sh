#!/usr/bin/env bash
# claude/ の設定を ~/.claude にシンボリックリンクで置く。
# 既にファイルがある場合は、<名前>.bak-<日時> に退避してからリンクする。
set -euo pipefail

src="$(cd "$(dirname "$0")" && pwd)"
dest="$HOME/.claude"
stamp="$(date +%Y%m%d%H%M%S)"

link() {
  local from="$src/$1" to="$dest/$1"
  mkdir -p "$(dirname "$to")"
  if [ -L "$to" ] && [ "$(readlink "$to")" = "$from" ]; then
    echo "そのまま: $to"
    return
  fi
  if [ -e "$to" ] || [ -L "$to" ]; then
    mv "$to" "$to.bak-$stamp"
    echo "退避: $to → $to.bak-$stamp"
  fi
  ln -s "$from" "$to"
  echo "リンク: $to → $from"
}

link CLAUDE.md
link settings.json
link hooks
link skills/guardrail

if [ ! -f "$src/hooks/github-blocked-owners.local" ]; then
  "$src/hooks/refresh-github-orgs"
fi
