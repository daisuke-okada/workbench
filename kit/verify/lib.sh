# verify の共通部品。プロジェクトの ./verify から source して使う。
#
#   . "$(dirname "$0")/.workbench/verify-lib.sh"
#   step "型チェック" npx tsc --noEmit
#   step "テスト"     npx vitest run
#   finish
#
# 全ステップを最後まで実行し、失敗したステップ名をまとめて報告する。
# 失敗が1つでもあれば終了コード 1 で終わる。

_wb_failed=()

step() {
  local name="$1"; shift
  printf '\n▶ %s: %s\n' "$name" "$*"
  if "$@"; then
    printf '✔ %s\n' "$name"
  else
    printf '✘ %s (終了コード %s)\n' "$name" "$?"
    _wb_failed+=("$name")
  fi
}

# コマンドが無いときは、入れ方を示して失敗させる(黙って飛ばさない)
need() {
  local cmd="$1" hint="$2"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    printf '✘ %s が見つかりません。入れ方: %s\n' "$cmd" "$hint"
    _wb_failed+=("$cmd が無い")
    return 1
  fi
}

finish() {
  echo
  if [ "${#_wb_failed[@]}" -eq 0 ]; then
    echo "verify: すべて通過"
    return 0
  fi
  echo "verify: 失敗 → ${_wb_failed[*]}"
  return 1
}
