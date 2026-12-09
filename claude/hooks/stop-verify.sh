#!/usr/bin/env bash
# Claude Code の Stop フック。
#
# プロジェクトが .workbench/stop-hook を持っていれば、作業を終える前に ./verify を実行する。
# 失敗したら終了コード 2 で止め、出力の末尾をエージェントに返して直させる。
#
# - 前回通過したときから作業ツリーが変わっていなければ、verify は飛ばす。
# - 同じセッションで 3 回続けて失敗したら、無限ループを避けるために止めるのをやめる。
# - 学習用(learn)の雛形は .workbench/stop-hook を持たない。
#   src/ は自分が書く途中のことがあり、エージェントには直せないため。
set -uo pipefail

input="$(cat)"
cwd="$(printf '%s' "$input" | jq -r '.cwd // empty')"
session="$(printf '%s' "$input" | jq -r '.session_id // "unknown"')"
[ -n "$cwd" ] || exit 0

root="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)" || exit 0
[ -f "$root/.workbench/stop-hook" ] && [ -x "$root/verify" ] || exit 0

gitdir="$(git -C "$root" rev-parse --absolute-git-dir)"
fingerprint="$(
  {
    git -C "$root" rev-parse HEAD 2>/dev/null
    git -C "$root" status --porcelain
    git -C "$root" diff HEAD 2>/dev/null
    git -C "$root" ls-files --others --exclude-standard | git -C "$root" hash-object --stdin-paths
  } | shasum | cut -d' ' -f1
)"
pass_file="$gitdir/workbench-verify-pass"
if [ -f "$pass_file" ] && [ "$(cat "$pass_file")" = "$fingerprint" ]; then
  exit 0
fi

count_file="${TMPDIR:-/tmp}/workbench-stop-$session"
output="$(cd "$root" && ./verify 2>&1)"
status=$?

if [ "$status" -eq 0 ]; then
  echo "$fingerprint" > "$pass_file"
  rm -f "$count_file"
  exit 0
fi

count=$(( $(cat "$count_file" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$count_file"
if [ "$count" -gt 3 ]; then
  rm -f "$count_file"
  echo "verify が3回続けて失敗したため、止めるのをやめました。状況を私に報告してください。" >&2
  exit 0
fi

{
  echo "./verify が失敗しています。原因を直してから作業を終えてください($count/3 回目)。"
  echo "直せない理由がある場合は、それを私に報告してください。"
  echo "--- verify の出力(末尾) ---"
  printf '%s\n' "$output" | tail -n 60
} >&2
exit 2
