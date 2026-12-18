#!/usr/bin/env bash
# verify-home-kitchen 功能地图静态门禁（macOS 自带 bash 3.2 可跑，只读，不联网、不起服务）。
# 用法：./.agents/skills/verify-home-kitchen/scripts/verify-check.sh
# 查什么：features/*.md 每个地图都严格含「## 子功能」「## 怎么操作」「## 容易看错的地方」三节，
#         「子功能」是带表头的表格；每个地图都被 features/README.md 链接；地图里提到的 tests/*.test.ts 真实存在。
# 退出 0 = 全过；退出 1 = 有红，逐条打印。真服务体检走 verify-ctl.sh doctor。
set -u

ROOT="$(cd "$(dirname "$0")/../../../.." && pwd -P)"
FEAT="$ROOT/.agents/skills/verify-home-kitchen/features"
fail=0
ok() { printf '  ✓ %s\n' "$*"; }
bad() { printf '  ✗ %s\n' "$*" >&2; fail=1; }

say() { printf '%s\n' "$*"; }
say "[verify-check] 工作树：$ROOT"

[ -d "$FEAT" ] || { say "FAIL 功能地图目录不存在：$FEAT"; exit 1; }
readme="$FEAT/README.md"
[ -f "$readme" ] || { say "FAIL 缺 features/README.md"; exit 1; }

for f in "$FEAT"/*.md; do
  name="$(basename "$f")"
  [ "$name" = "README.md" ] && continue
  say "[map] $name"
  for h in '## 子功能' '## 怎么操作' '## 容易看错的地方'; do
    if grep -qxF "$h" "$f"; then ok "含「$h」"; else bad "$name 缺「$h」"; fi
  done
  # 子功能表：表头分隔行 |---|---|---|
  if awk '/^## 子功能/{f=1;next} /^## /{f=0} f && /^\|[-| ]+\|$/{print; exit}' "$f" | grep -q .; then ok "「子功能」是表格"; else bad "$name「子功能」不是带表头的表格"; fi
  if grep -q "($name)" "$readme"; then ok "README 已链接"; else bad "features/README.md 没有链接 $name"; fi
  # 地图里引用的测试文件要真实存在
  for t in $(grep -o 'tests/[A-Za-z0-9._-]*\.test\.ts' "$f" | sort -u); do
    if [ -f "$ROOT/server/$t" ]; then ok "测试存在 server/$t"; else bad "$name 引用的 server/$t 不存在"; fi
  done
  # 三节之外不能出现没有文字的空节
  if awk '/^## /{if (h && !body) exit 1; h=1; body=0; next} NF {body=1} END{if (h && !body) exit 1}' "$f"; then ok "没有空节"; else bad "$name 有空的二级标题"; fi
done

# README 里链接的目标必须存在（防地图改名后留死链）
for l in $(grep -o '](\([A-Za-z0-9._-]*\.md\))' "$readme" | sed 's/^](//; s/)$//' | sort -u); do
  if [ -f "$FEAT/$l" ]; then ok "README 链接目标存在：$l"; else bad "README 链接了不存在的地图：$l"; fi
done

if [ "$fail" -ne 0 ]; then say "[verify-check] FAIL：功能地图有红"; exit 1; fi
say "[verify-check] PASS：功能地图门禁全过"
exit 0
