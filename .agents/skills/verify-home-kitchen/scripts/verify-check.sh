#!/usr/bin/env bash
# 功能地图自检（只读）。macOS 自带 bash 3.2 + BSD 工具可跑。
# 用法：verify-check.sh [features/xxx.md ...]
#   不传参数：检查 features/*.md 全部 + README.md 里登记的地图文件真实存在
#   传参数  ：只检查指定的地图文件
# 每张地图必须：
#   1) 严格包含四节：## 子功能、## 怎么到这里、## 怎么操作、## 容易看错的地方（原样文字的二级标题）
#   2) 「子功能」下有表头 | # | 形态 × 入口 | 怎么判断成了 |
#   3) 地图里提到的 server/tests/*.test.ts 必须真实存在
#   4) 地图里用反引号写的接口（`GET /xxx`）必须在 server/src/modules/**/routes.ts 里注册
# 任一条不对退出 1。
set -u

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
ROOT="$(cd "$SKILL_DIR/../../.." && pwd -P)"
FEAT="$SKILL_DIR/features"
BT='`'
fail=0
say() { printf '%s\n' "$*"; }
bad() { say "  ✗ $*"; fail=1; }
ok() { say "  ✓ $*"; }

if [ "$#" -gt 0 ]; then
  files=""
  for f in "$@"; do
    [ -f "$f" ] || f="$FEAT/$(basename "$f")"
    files="$files $f"
  done
else
  files="$(ls "$FEAT"/*.md | grep -v '/README.md$')"
  # README 里登记的地图必须真实存在
  for m in $(grep -oE '\]\([a-z0-9-]+\.md\)' "$FEAT/README.md" | tr -d ']()' | sort -u); do
    if [ -f "$FEAT/$m" ]; then ok "README 登记的地图存在：$m"; else bad "README 登记了但文件不存在：$m"; fi
  done
fi

routes="$(mktemp -t hk-routes)"
miss="$(mktemp -t hk-miss)"
trap 'rm -f "$routes" "$miss"' EXIT
cat "$ROOT"/server/src/modules/*/routes.ts >"$routes" 2>/dev/null

check_api() { # check_api <METHOD> </path>
  m="$(printf '%s' "$1" | tr 'A-Z' 'a-z')"; p="$2" # 地图里方法大写，代码里 app.get 小写
  rp="${p#/api/v1}"
  if grep -F ".$m('$rp'" "$routes" >/dev/null 2>&1 || grep -F ".$m('/$rp'" "$routes" >/dev/null 2>&1; then
    ok "接口已注册：$m $p"
  else
    echo "$m $p" >>"$miss"
  fi
}

for f in $files; do
  say "[verify-check] $(basename "$f")"
  [ -f "$f" ] || { bad "文件不存在：$f"; continue; }
  for sec in '## 子功能' '## 怎么到这里' '## 怎么操作' '## 容易看错的地方'; do
    if grep -qxF -- "$sec" "$f"; then ok "有「$sec」"; else bad "缺少「$sec」"; fi
  done
  if grep -qF -- '| # | 形态 × 入口 | 怎么判断成了 |' "$f"; then ok "子功能表头齐全"; else bad "「子功能」缺表头 | # | 形态 × 入口 | 怎么判断成了 |"; fi

  # 引用的测试文件
  for t in $(grep -oE 'server/tests/[A-Za-z0-9._-]+\.test\.ts' "$f" | sort -u); do
    if [ -f "$ROOT/$t" ]; then ok "测试存在：$t"; else bad "地图引用的测试不存在：$t"; fi
  done

  # 引用的接口：`GET /xxx`、`POST /a/:id/b`（代码里注册为 app.get('/xxx' …)）；路径写到一半的（以 / 结尾）跳过
  : >"$miss"
  grep -oE "${BT}(GET|POST|PATCH|PUT|DELETE) /[A-Za-z0-9./:_-]+" "$f" | tr -d "$BT" | sort -u |
    while read -r m p; do
      [ -n "$m" ] && [ -n "$p" ] || continue
      case "$p" in */) continue ;; esac
      check_api "$m" "$p"
    done
  if [ -s "$miss" ]; then while read -r line; do bad "地图写了但 routes.ts 里没注册：$line"; done <"$miss"; fi
done

if [ $fail = 0 ]; then say "[verify-check] 全部通过"; else say "[verify-check] 有未通过项"; fi
exit $fail
