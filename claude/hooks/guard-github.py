#!/usr/bin/env python3
"""Claude Code の PreToolUse フック(Bash)。GitHub 上で触ってよい範囲を機械的に制限する。

ルール:
1. 自分が所属する organization には、読み取りも書き込みも一切触れない。
   - gh org、gh api の orgs/ / organization、--org の指定は、対象を問わず止める。
2. 自分以外のアカウント(他人・他の organization)への書き込みは止める。読み取り(clone など)は許可する。
3. 判定に必要な情報が無いときは、止める側に倒す。

設定ファイル(このファイルと同じフォルダ):
- github-allowed-owners        書き込んでよいアカウント(公開してよい)
- github-blocked-owners.local  所属 organization の一覧(git 管理外)。
                               refresh-github-orgs で gh api user/orgs から作る。

止めるときは終了コード 2 で、理由と代わりにすべきことを stderr に返す。
"""
import json
import os
import re
import shlex
import subprocess
import sys

HERE = os.environ.get("GUARD_GITHUB_CONFIG_DIR") or os.path.dirname(os.path.realpath(__file__))
OPERATORS = {";", "&&", "||", "|", "&", "(", ")", "\n"}

OWNER_REPO = re.compile(r"^([A-Za-z0-9][A-Za-z0-9-]*)/[A-Za-z0-9._-]+$")
GITHUB_URL = re.compile(r"github\.com[:/]+([A-Za-z0-9][A-Za-z0-9-]*)", re.I)
URL_NON_OWNERS = {"settings", "login", "orgs", "organizations", "marketplace", "apps", "features"}

# gh <group> <action> のうち書き込みにあたるもの
WRITE_ACTIONS = {
    "repo": {"create", "delete", "edit", "archive", "unarchive", "rename", "sync",
             "fork", "deploy-key", "set-default"},
    "pr": {"create", "merge", "close", "reopen", "comment", "edit", "review", "ready", "lock", "unlock"},
    "issue": {"create", "close", "reopen", "comment", "edit", "delete", "transfer", "pin",
              "unpin", "lock", "unlock", "develop"},
    "release": {"create", "delete", "edit", "upload", "delete-asset"},
    "secret": {"set", "delete"},
    "variable": {"set", "delete"},
    "label": {"create", "delete", "edit", "clone"},
    "workflow": {"run", "enable", "disable"},
    "run": {"cancel", "rerun", "delete"},
    "cache": {"delete"},
    "ruleset": set(),
    "project": {"create", "delete", "edit", "close", "copy", "item-add", "item-create",
                "item-delete", "item-edit", "item-archive", "field-create", "field-delete",
                "link", "unlink", "mark-template"},
}
REPO_SCOPED_GROUPS = set(WRITE_ACTIONS) - {"repo", "project"} | {"browse"}


class Policy:
    def __init__(self):
        self.allowed = self._read("github-allowed-owners")
        self.blocked = self._read("github-blocked-owners.local")

    @staticmethod
    def _read(name):
        path = os.path.join(HERE, name)
        if not os.path.exists(path):
            return None
        with open(path, encoding="utf-8") as f:
            return {line.strip().lower() for line in f
                    if line.strip() and not line.lstrip().startswith("#")}

    def violation(self, owner, write, what):
        """owner への操作が許されないなら理由を返す。"""
        owner = owner.lower()
        if self.allowed and owner in self.allowed:
            return None
        if self.blocked is None:
            return (f"{what}: 所属 organization の一覧(github-blocked-owners.local)が無いため、"
                    f"{owner} が organization か判定できません。"
                    "~/dev/claude/hooks/refresh-github-orgs を実行してもらってください。")
        if owner in self.blocked:
            return f"{what}: {owner} は所属している organization です。読み取りも含めて触れません。"
        if write:
            return f"{what}: {owner} は自分のアカウントではないため、書き込みはできません。"
        return None


def segments(command):
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|()\n")
    lexer.whitespace_split = True
    lexer.commenters = ""
    current = []
    for token in lexer:
        if token in OPERATORS or set(token) <= set(";&|"):
            if current:
                yield current
            current = []
        else:
            current.append(token)
    if current:
        yield current


def strip_prefix(words):
    while words and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0])
                     or words[0] in {"env", "sudo", "command", "exec", "time", "nohup"}):
        words = words[1:]
    return words


def remote_owner(cwd, remote="origin"):
    try:
        url = subprocess.run(["git", "-C", cwd, "remote", "get-url", remote],
                             capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    m = GITHUB_URL.search(url)
    return m.group(1) if m else None


def option_value(words, *names):
    for i, w in enumerate(words):
        for name in names:
            if w == name and i + 1 < len(words):
                return words[i + 1]
            if w.startswith(name + "="):
                return w.split("=", 1)[1]
    return None


def owner_of(text):
    m = OWNER_REPO.match(text) or GITHUB_URL.search(text)
    return m.group(1) if m else None


def check_gh_api(args, policy):
    joined = " ".join(args)
    if re.search(r"(^|[\s/])(orgs?|organizations)(/|\?|\s|$)", joined) or re.search(r"organization", joined, re.I):
        return "gh api で organization の API を呼ぼうとしています。"
    method = (option_value(args, "-X", "--method") or "").upper()
    has_fields = any(w in {"-f", "-F", "--field", "--raw-field", "--input"}
                     or re.match(r"^--(raw-)?field=|^-[fF].", w) for w in args)
    write = method in {"POST", "PUT", "PATCH", "DELETE"} or (has_fields and method != "GET")
    if "graphql" in args:
        if re.search(r"\bmutation\b", joined):
            return "gh api graphql の書き込み(mutation)は、対象を判定できないため止めています。"
        return None
    for w in args[1:]:
        m = re.match(r"^/?(?:repos|users)/([A-Za-z0-9-]+)", w)
        if m:
            reason = policy.violation(m.group(1), write, "gh api")
            if reason:
                return reason
    return None


def check_gh(words, cwd, policy):
    args = words[1:]
    if not args:
        return None
    group = args[0]
    action = args[1] if len(args) > 1 else ""

    if group == "org":
        return "gh org は organization を操作するコマンドです。"
    if option_value(args, "--org") is not None:
        return "--org の指定は organization を対象にするため止めています。"
    if group == "api":
        return check_gh_api(args, policy)

    write = action in WRITE_ACTIONS.get(group, set()) or group == "ruleset"
    owner_flag = option_value(args, "--owner")
    if owner_flag:
        reason = policy.violation(owner_flag, write or group == "project", f"gh {group} --owner")
        if reason:
            return reason

    repo = option_value(args, "-R", "--repo")
    if repo and owner_of(repo):
        return policy.violation(owner_of(repo), write, f"gh {group} {action}")

    if group == "repo" and len(args) >= 3:
        target = next((w for w in args[2:] if not w.startswith("-")), None)
        if target and owner_of(target):
            return policy.violation(owner_of(target), write, f"gh repo {action}")
        if action == "create":
            return None  # owner を付けない create は自分のアカウントに作られる

    if not repo and (group in REPO_SCOPED_GROUPS or group == "repo"):
        owner = remote_owner(cwd)
        if owner:
            return policy.violation(owner, write, f"gh {group} {action}(このフォルダの remote)")
    return None


def check_git(words, cwd, policy):
    args = list(words[1:])
    while len(args) >= 2 and args[0] == "-C":
        cwd = os.path.join(cwd, args[1])
        args = args[2:]
    if not args:
        return None
    if args[0] == "push":
        positional = [w for w in args[1:] if not w.startswith("-")]
        target = positional[0] if positional else "origin"
        owner = owner_of(target) or remote_owner(cwd, target)
        if owner:
            return policy.violation(owner, True, "git push")
    if args[0] == "remote" and len(args) >= 2 and args[1] in {"add", "set-url"}:
        for w in args[2:]:
            owner = owner_of(w) if "github.com" in w else None
            if owner:
                return policy.violation(owner, True, f"git remote {args[1]}")
    return None


def check(command, cwd, policy):
    if re.search(r"(api\.)?github\.com/+(orgs|organizations)\b", command):
        return "organization のページ・API の URL が含まれています。"
    for m in GITHUB_URL.finditer(command):
        if m.group(1).lower() in URL_NON_OWNERS:
            continue
        # URL は読み取りでも、所属 organization なら止める
        reason = policy.violation(m.group(1), False, "GitHub URL")
        if reason:
            return reason

    try:
        segs = list(segments(command))
    except ValueError:
        if re.search(r"\bgh\b|\bgit\b", command):
            return "コマンドを解析できなかったため、GitHub 操作として止めています。"
        return None

    for words in segs:
        words = strip_prefix(words)
        if not words:
            continue
        name = os.path.basename(words[0])
        if name in {"gh", "git"} and policy.blocked:
            for w in words[1:]:
                for part in re.split(r"[/:=@\s]+", w.lower()):
                    if part in policy.blocked:
                        return f"{name} コマンドに所属 organization({part})の名前が含まれています。"
        reason = None
        if name == "gh":
            reason = check_gh(words, cwd, policy)
        elif name == "git":
            reason = check_git(words, cwd, policy)
        if reason:
            return reason
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return 0
    command = (data.get("tool_input") or {}).get("command") or ""
    cwd = data.get("cwd") or os.getcwd()
    policy = Policy()
    reason = check(command, cwd, policy)
    if not reason:
        return 0
    allowed = ", ".join(sorted(policy.allowed or [])) or "(未設定)"
    print(
        f"GitHub ガード: {reason}\n"
        f"書き込んでよいアカウントは {allowed} だけです。所属 organization には読み取りも含めて触れません。\n"
        "この操作が本当に必要なら、実行せずに理由を私に説明し、私自身に実行してもらってください。",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    sys.exit(main())
