#!/usr/bin/env bash
# home-kitchen 项目入队任务书硬检查（.factory/brief-check.sh）
# 拦截：判据格式不合规 / 空判据 / 引用作者报告 / origin/<branch> 两点或三点 diff /
# 触及 miniprogram/ 未写合规门禁 / 触及 shared/ 未写同步门禁 / 判据引用不存在的仓库路径。
set -eu
brief="${1:-}"
role="${3:-${FAC_ROLE:-}}"
[ -n "$brief" ] && [ -f "$brief" ] || exit 0
case "$role" in
  作者|返工) ;;
  *) exit 0 ;;
esac

script_dir="$(cd "$(dirname "$0")" && pwd -P)"
if [ -n "${FAC_PROJECT_ROOT:-}" ] && [ -d "$FAC_PROJECT_ROOT/.factory" ]; then
  proj_root="$FAC_PROJECT_ROOT"
else
  proj_root="$(cd "$script_dir/.." && pwd -P)"
fi

python3 - "$brief" "$proj_root" <<'PY'
import fnmatch, os, re, sys

text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
root = sys.argv[2]
errs = []

territory = ""
for line in text.splitlines():
    s = line.strip()
    if not s:
        break
    if s.startswith("地盘：") or s.startswith("地盘:"):
        territory = s.split("：", 1)[-1] if "：" in s else s.split(":", 1)[-1]

CRITERION_RE = re.compile(r"^(?:- )?A([1-9][0-9]*) \[(测试|接口|界面|实机|人看)\] +(\S(?:.*?\S)?)[ \t]*→[ \t]*(\S(?:.*?\S)?)[ \t]*$")
CRITERION_LIKE_RE = re.compile(r"^(?:-\s*)?A([1-9][0-9]*)(?=$|[\s\[（(：:])")
CRITERIA_SECTION_RE = re.compile(r"^##\s+(?:(?:(?:完成[/／]?验收|完成|验收)\s*)?判据|(?:完成|验收|交付)(?:[/／](?:完成|验收|交付))*\s*标准)(?:$|[（(\s：:])")
FENCE_RE = re.compile(r"^[ \t]*(?:```|~~~)")
VALID_KINDS = {"测试", "接口", "界面", "实机", "人看"}

lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
sections = []
st = {"in": False, "fence": False, "title": "", "line": 0, "valid": 0, "err0": 0, "lines": []}

def close_section():
    if not st["in"]:
        return
    if st["valid"] == 0 and len(errs) == st["err0"]:
        errs.append("第 %d 行 判据节「%s」没有任何有效判据行：请写 - A1 [测试] 怎么做 → 期望" % (st["line"], st["title"]))
    sections.append("\n".join(st["lines"]))
    st["in"] = False

for lineno, line in enumerate(lines, 1):
    if FENCE_RE.match(line):
        st["fence"] = not st["fence"]
        continue
    if st["fence"]:
        continue
    if re.match(r"^##\s", line):
        close_section()
        if CRITERIA_SECTION_RE.match(line):
            st.update({"in": True, "title": line.strip().lstrip("#").strip(), "line": lineno,
                       "valid": 0, "err0": len(errs), "lines": []})
        continue
    if not st["in"]:
        continue
    st["lines"].append(line)
    if CRITERION_RE.match(line):
        st["valid"] += 1
        continue
    if not CRITERION_LIKE_RE.match(line):
        continue
    s = line.strip()
    km = re.search(r"\[([^\]]+)\]", s)
    if km and km.group(1) not in VALID_KINDS:
        errs.append("判据验法 [{}] 不在五类（测试/接口/界面/实机/人看）内：{}".format(km.group(1), s[:90]))
    elif "→" not in s:
        errs.append("判据行缺少「→」分隔（测试命令 → 期望结果）：{}".format(s[:90]))
    else:
        errs.append("判据行写法不合规（应为 - A<数字> [测试|接口|界面|实机|人看] 怎么做 → 期望）：{}".format(s[:90]))

close_section()
crit_body = "\n".join(sections)

if crit_body:
    if "作者报告" in crit_body:
        errs.append("判据中不得以「作者报告」为验收入口：请改成直接跑命令或查代码/证据")
    if re.search(r"git\s+diff\b[^\n]*origin/[A-Za-z0-9._/-]+", crit_body):
        errs.append("判据中避免写 `git diff origin/<分支>`（远程裸仓可能无该追踪分支）；请改写 `<起点提交>..HEAD` 或 `git log`")

    if re.search(r"(?:^|\s)miniprogram/", territory):
        if "check-mp-compliance" not in crit_body and "fac-check.sh" not in crit_body:
            errs.append("地盘触及 miniprogram/：请在判据里明确跑 `node scripts/check-mp-compliance.mjs` 或 `./scripts/fac-check.sh` 守住个人主体 2.1 合规门禁")

    if re.search(r"(?:^|\s)shared/", territory):
        if "sync-shared" not in crit_body and "fac-check.sh" not in crit_body:
            errs.append("地盘触及 shared/：请在判据里明确跑 `node scripts/sync-shared.mjs --check --bundle` 或 `./scripts/fac-check.sh`")

    path_re = re.compile(r"(?<![A-Za-z0-9_./-])((?:\./)?(?:scripts|server|miniprogram|web|shared|\.agents/skills)/[A-Za-z0-9_./*?\[\]-]+)")
    territory_tokens = [t.strip("\"'`“”‘’（）()[]<>，,、;；") for t in re.split(r"\s+", territory.strip()) if t.strip()]

    def strip_dot(p):
        while p.startswith("./"):
            p = p[2:]
        return p

    def in_territory(path):
        path = strip_dot(path)
        for tok in territory_tokens:
            t = strip_dot(tok)
            base = t.rstrip("/")
            if base.endswith("/**"):
                base = base[:-3].rstrip("/")
            elif base.endswith("/*"):
                base = base[:-2].rstrip("/")
            if base and (path == base or path.startswith(base + "/")):
                return True
            if t and fnmatch.fnmatchcase(path, t.rstrip("/") or t):
                return True
        return False

    missing, seen = [], set()
    for m in path_re.finditer(crit_body):
        raw = m.group(1)
        if any(c in raw for c in "*?["):
            continue
        end = m.end()
        if end < len(crit_body) and crit_body[end] in "*?[{":
            continue
        rel = strip_dot(raw).rstrip(".,;:")
        if not rel or rel.endswith("/") or rel in seen:
            continue
        seen.add(rel)
        full = os.path.join(root, *rel.split("/"))
        if os.path.isdir(full) or os.path.isfile(full) or in_territory(rel):
            continue
        missing.append(rel)
    if missing:
        errs.append("判据引用的仓库路径不存在：{}；改成真实路径，或把本轮新建文件/目录写进 地盘：".format("、".join(missing)))

if errs:
    for e in errs:
        print("brief-check: " + e)
    sys.exit(2)
PY
