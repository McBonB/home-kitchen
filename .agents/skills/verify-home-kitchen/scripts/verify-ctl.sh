#!/usr/bin/env bash
# verify-home-kitchen 控制器。macOS 自带 bash 3.2 + BSD 工具可跑。
# 用法：verify-ctl.sh start | doctor | drive | stop
# start  用当前工作树的代码起一份隔离的后端（临时 SQLite、随机端口），等到 /api/v1/health 真 200
# doctor 只读体检：代码身份、没连真服务、fac-check、禁区文件；退出码写进 _tmp/evidence/doctor.verdict
# drive  可重复的接口/命令验证，回包与退出码写进 _tmp/evidence/
# stop   只按 _tmp/evidence/server.pid 关自己起的那一份，不删证据
#
# 两种形态（看 server/package.json 在不在）：
#   预备模式：server/ 还没合进来。start 只初始化证据目录、记工作树身份；doctor/drive 跑静态门禁。
#   真服务模式：start 起真 Fastify；doctor 真调 /api/v1/health；drive 真打接口。

set -u

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
ROOT="$(cd "$SKILL_DIR/../../.." && pwd -P)"
EV="$ROOT/_tmp/evidence"
LOGS="$EV/logs"
mkdir -p "$EV" "$LOGS"

fail=0
say() { printf '%s\n' "$*"; }
bad() { printf 'FAIL %s\n' "$*" >>"$LOGS/failures.log"; say "  ✗ $*"; fail=1; }
ok() { say "  ✓ $*"; }
stamp() { date '+%Y%m%d-%H%M%S'; }

# ---------- 共用小工具 ----------
mode() { [ -f "$ROOT/server/package.json" ] && echo real || echo prep; }
head_sha() { git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown; }

free_port() {
  node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()});"
}

# 装依赖（全新工作树）：server/ 缺 node_modules 或 miniprogram/ 缺 tsc 时自动装。有 lock 就 npm ci，否则 npm install。
# 只装依赖，不放宽任何检查；不联网之外的事一概不做。
ensure_deps() {
  if [ -f "$ROOT/server/package.json" ] && [ ! -d "$ROOT/server/node_modules" ]; then
    say "[deps] server/node_modules 不在，npm install …"
    if [ -f "$ROOT/server/package-lock.json" ]; then npm --prefix "$ROOT/server" ci --no-audit --no-fund >>"$LOGS/npm-install.log" 2>&1
    else npm --prefix "$ROOT/server" install --no-audit --no-fund >>"$LOGS/npm-install.log" 2>&1; fi
    [ -d "$ROOT/server/node_modules" ] || { say "[deps] server 依赖没装上，看 $LOGS/npm-install.log"; return 1; }
  fi
  if [ -f "$ROOT/miniprogram/package.json" ] && [ ! -x "$ROOT/miniprogram/node_modules/.bin/tsc" ]; then
    say "[deps] miniprogram 缺 tsc（fac-check 要跑小程序类型检查），npm install …"
    if [ -f "$ROOT/miniprogram/package-lock.json" ]; then npm --prefix "$ROOT/miniprogram" ci --no-audit --no-fund >>"$LOGS/npm-install.log" 2>&1
    else npm --prefix "$ROOT/miniprogram" install --no-audit --no-fund >>"$LOGS/npm-install.log" 2>&1; fi
    [ -x "$ROOT/miniprogram/node_modules/.bin/tsc" ] || { say "[deps] miniprogram 依赖没装上，看 $LOGS/npm-install.log"; return 1; }
  fi
}

# 进程的工作目录（用来确认跑的是哪个工作树的代码）
proc_cwd() { lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; }
proc_cmd() { ps -o command= -p "$1" 2>/dev/null; }
pgid_of() { ps -o pgid= -p "$1" 2>/dev/null | tr -d ' '; }

read_server_env() {
  PORT=""; PID=""; PGID=""; DBFILE=""
  [ -f "$EV/server.env" ] || return 1
  # shellcheck disable=SC1091
  . "$EV/server.env"
  [ -n "${PORT:-}" ] && [ -n "${PID:-}" ]
}

http() { # http <方法> <路径> <输出文件>；打印状态码
  curl -sS -m 10 -o "$3" -w '%{http_code}' -X "$1" "http://127.0.0.1:$PORT$2" 2>>"$LOGS/curl.err" || echo 000
}

is_wal() { # SQLite 日志模式是不是 wal
  [ -n "$DBFILE" ] && [ -f "$DBFILE" ] || return 1
  node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1],{readOnly:true});console.log(d.prepare('PRAGMA journal_mode').get().journal_mode)" "$DBFILE" 2>/dev/null | grep -qi '^wal'
}

# =====================================================================
# start
# =====================================================================
cmd_start() {
  local m; m="$(mode)"
  say "[start] 工作树：$ROOT"
  say "[start] 形态：${m}（HEAD $(head_sha)）"
  { echo "head=$(head_sha)"; echo "toplevel=$(git -C "$ROOT" rev-parse --show-toplevel 2>/dev/null)"; echo "root=$ROOT"; echo "mode=$m"; echo "at=$(stamp)"; } >"$EV/worktree.identity"

  if read_server_env 2>/dev/null && [ -n "$(proc_cmd "$PID")" ]; then
    say "[start] 已经有一份在跑（pid ${PID}，端口 ${PORT}）。要用新的先 ./verify-ctl.sh stop"
    return 0
  fi

  if [ "$m" = prep ]; then
    say "[start] server/package.json 还没有：预备模式，不起服务。证据目录 $EV 已初始化。"
    say "[start] 接下来跑 ./verify-ctl.sh doctor"
    return 0
  fi

  command -v node >/dev/null || { say "[start] 没有 node"; return 1; }
  command -v curl >/dev/null || { say "[start] 没有 curl"; return 1; }

  local port dbfile
  port="$(free_port)" || { say "[start] 拿不到空闲端口"; return 1; }
  dbfile="$EV/kitchen-verify.db"
  rm -f "$dbfile" "$dbfile-wal" "$dbfile-shm"

  # 装依赖（全新工作树）：server + miniprogram（doctor 的 fac-check 要跑小程序 tsc）
  ensure_deps || return 1

  local script
  script="$(node -e 'const s=require(process.argv[1]).scripts||{};console.log(s.verify?"verify":s.start?"start":s.dev?"dev":"")' "$ROOT/server/package.json")"
  [ -n "$script" ] || { say "[start] server/package.json 没有 dev/start/verify 脚本"; return 1; }

  # 隔离环境变量。只用临时库和本机回环；不读 server/.env（doctor 会查它）
  local passcode jwt
  passcode="verify-local-passcode"
  jwt="verify-local-jwt-secret-0000000000000000000000000000"
  say "[start] 端口 ${port}，库 ${dbfile}，脚本 npm run $script"

  # 换掉可能继承来的真凭据
  local v
  for v in WEBHOOK_URL WEBHOOK_KEY WECHAT_APP_SECRET WX_APP_SECRET APPSECRET WECHAT_APPID WX_APPID DATABASE_URL PORT HOST JWT_SECRET FAMILY_JOIN_PASSCODE DEV_ALLOW_SELF_VERIFY NODE_ENV; do unset "$v"; done
  # 只看变量名，不看值（PATH 里可能带 xiaofan 字样）
  for v in $(env | cut -d= -f1 | grep -Ei '^(WEBHOOK|NOTIFY|BARK|SERVERCHAN|FEISHU|LARK|WECHAT_|WEIXIN_|WX_|.*APP_?SECRET)'); do unset "$v"; done

  set -m # 让后台进程自成进程组，stop 时整组关
  PORT="$port" HOST=127.0.0.1 NODE_ENV=development DATABASE_URL="file:$dbfile" \
    DEV_MOCK_WX_LOGIN=true FAMILY_JOIN_PASSCODE="$passcode" JWT_SECRET="$jwt" TZ=Asia/Shanghai \
    npm --prefix "$ROOT/server" run "$script" >"$LOGS/server.log" 2>&1 &
  local pid=$!
  set +m
  PGID="$(pgid_of "$pid")"

  # 等真正就绪：进程活着 且 /api/v1/health 返回 200
  local i code
  PORT="$port"
  for i in $(seq 1 60); do
    [ -n "$(proc_cmd "$pid")" ] || { say "[start] 进程退出了，看 $LOGS/server.log"; tail -30 "$LOGS/server.log"; return 1; }
    code="$(http GET /api/v1/health "$EV/start.health.json")"
    [ "$code" = 200 ] && break
    sleep 1
  done
  if [ "$code" != 200 ]; then
    say "[start] 60 秒内 /api/v1/health 没有返回 200（最后 ${code}）。关掉这次起的进程，看 $LOGS/server.log"
    kill -TERM -- "-${PGID:-$pid}" 2>/dev/null; sleep 1
    kill -KILL -- "-${PGID:-$pid}" 2>/dev/null
    { echo "[start] $(stamp) 失败：health=$code，已关 pid=$pid"; } >>"$LOGS/start.log"
    tail -20 "$LOGS/server.log"
    return 1
  fi

  { echo "PORT=$port"; echo "PID=$pid"; echo "PGID=${PGID:-$pid}"; echo "DBFILE=$dbfile"; echo "HEAD=$(head_sha)"; echo "ROOT=$ROOT"; } >"$EV/server.env"
  echo "PID=$pid" >"$EV/server.pid"   # 只记进程号；stop 认 server.env
  { echo "[start] $(stamp) 就绪：pid=$pid pgid=${PGID:-?} port=$port head=$(head_sha) script=$script"; } >>"$LOGS/start.log"
  say "[start] 就绪：GET http://127.0.0.1:$port/api/v1/health → 200（pid ${pid}）"
  say "[start] 关：./verify-ctl.sh stop"
}

# =====================================================================
# doctor
# =====================================================================
cmd_doctor() {
  local m; m="$(mode)"
  local started; started="$(date +%s)"
  : >"$LOGS/failures.log"
  local out="$EV/doctor.log"
  : >"$out"
  local dr; dr="$EV/runs/$(stamp)-doctor"; mkdir -p "$dr"
  say "[doctor] 工作树：$ROOT"
  say "[doctor] 形态：$m"

  # 1) 跑的是这个工作树的代码吗
  if [ "$m" = real ]; then
    if ! read_server_env; then
      bad "没有 $EV/server.env（或没有 PID/PORT）。先 ./verify-ctl.sh start"
    elif [ -z "$(proc_cmd "$PID")" ]; then
      bad "server.env 记的 pid $PID 已经不在了。重新 ./verify-ctl.sh start"
    else
      local cwd rec_head
      cwd="$(proc_cwd "$PID")"
      case "$cwd" in
        "$ROOT"|"$ROOT"/*) ok "pid $PID 的工作目录在当前工作树内：$cwd" ;;
        *) bad "pid $PID 的工作目录是 ${cwd}，不是当前工作树 $ROOT —— 跑的不是这份代码" ;;
      esac
      rec_head="$(sed -n 's/^HEAD=//p' "$EV/server.env")"
      if [ "$rec_head" != "$(head_sha)" ]; then
        bad "启动时的 HEAD 是 ${rec_head}，现在是 $(head_sha) —— 启动后又提交过，重起再验"
      else ok "HEAD 一致：$rec_head"; fi
      # 监听端口的是不是这个进程（或它的子孙）
      local listener_pids
      listener_pids="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -Fp 2>/dev/null | sed -n 's/^p//p' | sort -u | tr '\n' ' ')"
      if [ -z "$listener_pids" ]; then
        bad "端口 $PORT 没人监听"
      else
        local family; family=" $PID $(pgrep -P "$PID" 2>/dev/null | tr '\n' ' ')"
        local lp hit=0
        for lp in $listener_pids; do
          # 往上追父进程，看是否落在 npm 这一棵里
          local a="$lp" n=0
          while [ -n "$a" ] && [ "$a" -gt 1 ] && [ $n -lt 8 ]; do
            case "$family" in *" $a "*) hit=1 ;; esac
            a="$(ps -o ppid= -p "$a" 2>/dev/null | tr -d ' ')"; n=$((n + 1))
          done
        done
        [ $hit = 1 ] && ok "端口 $PORT 的监听进程属于 pid $PID 这一棵" || bad "端口 $PORT 被别的进程占着（pid ${listener_pids}），不是 pid $PID"
      fi
      # 2) 没连真服务：进程命令行/环境里没有线上地址和真密钥；没有对外已建立的连接；库是证据目录里的临时库
      local envdump
      envdump="$(ps eww -o command= -p "$PID" 2>/dev/null)"
      if printf '%s' "$envdump" | grep -Eiq 'xiaofan\.store|qyapi\.weixin|open\.weixin\.qq|feishu|api\.day\.app|sctapi|ftqq'; then
        bad "进程环境里有线上地址或真推送地址：$(printf '%s' "$envdump" | grep -Eio 'xiaofan\.store|qyapi\.weixin|open\.weixin\.qq|feishu|api\.day\.app|sctapi|ftqq' | sort -u | tr '\n' ' ')"
      else ok "进程环境里没有线上地址/Webhook 地址"
      fi
      if [ -d "$ROOT/server/.env" ] || [ -f "$ROOT/server/.env" ] || [ -f "$ROOT/.env" ]; then
        bad "工作树里有 .env（$(ls -d "$ROOT/.env" "$ROOT/server/.env" 2>/dev/null | tr '\n' ' ')）—— dotenv 会把它读进进程。挪走再验，别读它内容"
      else ok "工作树里没有 .env"
      fi
      local ext
      ext="$(lsof -nP -a -p "$PID" -iTCP -sTCP:ESTABLISHED 2>/dev/null | awk 'NR>1{print $9}' | grep -v '^127\.0\.0\.1:' | grep -v '^\[::1\]' | tr '\n' ' ')"
      for lp in $(pgrep -P "$PID" 2>/dev/null); do
        ext="$ext $(lsof -nP -a -p "$lp" -iTCP -sTCP:ESTABLISHED 2>/dev/null | awk 'NR>1{print $9}' | grep -v '^127\.0\.0\.1:' | tr '\n' ' ')"
      done
      [ -z "${ext// /}" ] && ok "没有对外的已建立连接" || bad "进程连着外部地址：$ext"
      if [ -f "$ROOT/data/kitchen.db" ] && [ -n "$(lsof "$ROOT/data/kitchen.db" 2>/dev/null)" ]; then
        bad "进程开着工作树里的 data/kitchen.db（不是临时库）"
      else ok "没开 data/kitchen.db"
      fi
      if printf '%s' "$envdump" | grep -q 'DEV_ALLOW_SELF_VERIFY=true'; then
        bad "DEV_ALLOW_SELF_VERIFY=true：防自销账被关了，不能当验收环境"
      else ok "DEV_ALLOW_SELF_VERIFY 没开"
      fi
      # 3) 真调 health：200 且 wal
      local code body
      code="$(http GET /api/v1/health "$dr/health.body")"
      body="$(cat "$dr/health.body" 2>/dev/null)"
      echo "GET /api/v1/health → $code $body" >>"$out"
      [ "$code" = 200 ] && ok "GET /api/v1/health → 200 $body" || bad "GET /api/v1/health → ${code}（要 200）"
      printf '%s' "$body" | grep -q '"ok":true' && ok "回包是统一协议 { ok: true, … }" || bad "health 回包没有 \"ok\":true"
      if is_wal; then ok "SQLite journal_mode = wal（${DBFILE}）"; else bad "SQLite 不是 wal 模式或库不存在：$DBFILE"; fi
      if [ -n "$DBFILE" ] && [ "${DBFILE#"$ROOT"/_tmp/evidence/}" = "$DBFILE" ]; then
        bad "库不在 $EV 里：$DBFILE"
      fi
    fi
  else
    ok "预备模式：没有服务可查，跳过进程身份 / health / wal"
  fi

  # 4) fac-check（全新工作树先补依赖；检查本身一项不减）
  ensure_deps || bad "依赖没装全，fac-check 没法跑全（看 $LOGS/npm-install.log）"
  say "[doctor] 跑 ./scripts/fac-check.sh …"
  if (cd "$ROOT" && ./scripts/fac-check.sh) >"$dr/fac-check.log" 2>&1; then
    ok "fac-check 退出 0"
  else
    bad "fac-check 退出 $?（看 $dr/fac-check.log）"; tail -20 "$dr/fac-check.log"
  fi

  # 5) 禁区文件没入库
  local forbidden
  forbidden="$(git -C "$ROOT" ls-files | grep -vE '(^|/)\.env\.example$' | grep -E '(^|/)\.env($|\.)|(^|/)data/kitchen\.db$|\.db-(wal|shm)$|(^|/)uploads/|(^|/)_tmp/' || true)"
  [ -z "$forbidden" ] && ok "禁区文件（.env / kitchen.db / *.db-wal|shm / uploads/ / _tmp/）都没入库" || bad "这些禁区文件被 git 跟踪了：$forbidden"

  # 6) 设计规格里的硬词还在（防止顺手把红线删了）
  local spec="$ROOT/docs/superpowers/specs/2026-12-17-home-kitchen-design.md" w
  for w in FORBIDDEN_SELF_BILL_VERIFY DEV_ALLOW_SELF_VERIFY kitchenId 'remainingQty > 0' IDEMPOTENCY_CONFLICT; do
    if grep -qF -- "$w" "$spec" "$ROOT/docs/superpowers/plans/2026-12-17-home-kitchen-implementation-plan.md"; then ok "规格/施工计划里有：$w"; else bad "规格和施工计划里都找不到：$w"; fi
  done

  printf '%s\n' "--- $(stamp) doctor 形态=$m head=$(head_sha) ---" >>"$out"
  cat "$LOGS/failures.log" >>"$out" 2>/dev/null
  local code=0; [ $fail = 0 ] || code=1
  echo "体检退出码：$code" >>"$out"
  echo "$code" >"$EV/doctor.verdict"
  cp "$out" "$dr/doctor.log"
  say "[doctor] 退出码 ${code}（记在 _tmp/evidence/doctor.verdict）。用时 $(( $(date +%s) - started ))s"
  return $code
}

# =====================================================================
# drive
# =====================================================================
cmd_drive() {
  local m; m="$(mode)"
  local dr; dr="$EV/runs/$(stamp)-drive"; mkdir -p "$dr"
  local rc=0
  say "[drive] 工作树：$ROOT 形态：$m → $dr"
  { echo "[drive] $(stamp) mode=$m head=$(head_sha)"; } >>"$LOGS/drive.log"

  # A. 规格红线在代码里的样子：现在只有文档，就查文档；server/ 来了以后再查代码
  local spec="$ROOT/docs/superpowers/specs/2026-12-17-home-kitchen-design.md"
  {
    echo "== 规格 v2 里 v1 主流程的接口 =="
    grep -nE 'POST /orders|chef-view|orders/:id/status|GET /bills|bills/:id/status|/auth/(wx-login|join|role)|GET /menu|coins/daily' "$spec"
  } >"$dr/spec-contract.log" 2>&1 || rc=1

  {
    echo "== 目录与托管库 =="
    ls "$ROOT"
    git -C "$ROOT" ls-files data 2>/dev/null
    echo "== data/catalog.db 能打开且不含私人表 =="
    if [ -f "$ROOT/data/catalog.db" ]; then
      node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1],{readOnly:true});for(const r of d.prepare(\"select name from sqlite_master where type='table'\").all())console.log(r.name)" "$ROOT/data/catalog.db"
    else echo "(data/catalog.db 还没有，第 1 件才建)"; fi
  } >"$dr/catalog.log" 2>&1

  if [ "$m" = prep ]; then
    say "[drive] 预备模式：没有接口可打。只跑了静态部分，地图行全部算没走到。"
    { echo "prep 模式：没有服务，接口场景没跑"; } >>"$LOGS/drive.log"
    return $rc
  fi

  read_server_env || { say "[drive] 没有在跑的服务，先 ./verify-ctl.sh start"; return 2; }
  [ -n "$(proc_cmd "$PID")" ] || { say "[drive] pid $PID 不在了，重起"; return 2; }
  local c
  # B. health 回包原样留档
  c="$(http GET /api/v1/health "$dr/health.body")"; echo "GET /api/v1/health $c $(cat "$dr/health.body")" >>"$dr/http.log"
  # C. 不带 token 打登录接口：不能是 200（规格：这些都要登录）
  local p
  for p in /api/v1/menu /api/v1/bills /api/v1/orders /api/v1/kitchen/status /api/v1/coins/daily-status; do
    c="$(http GET "$p" "$dr/unauth$(echo "$p" | tr '/' '_').body")"
    echo "GET $p (无 token) $c $(head -c 200 "$dr/unauth$(echo "$p" | tr '/' '_').body")" >>"$dr/http.log"
    if [ "$c" = 200 ]; then echo "FAIL 无 token 居然 200：$p" >>"$dr/http.log"; rc=1; fi
  done
  # D. 错口令进不了厨房：口令错不能拿到 token
  c="$(curl -sS -m 10 -o "$dr/join-bad.body" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
    -d '{"passcode":"wrong-passcode-for-verify"}' "http://127.0.0.1:$PORT/api/v1/auth/join" 2>>"$LOGS/curl.err" || echo 000)"
  echo "POST /api/v1/auth/join (错口令) $c $(head -c 300 "$dr/join-bad.body")" >>"$dr/http.log"
  if [ "$c" = 200 ] || grep -qiE '"(token|accessToken|jwt)"' "$dr/join-bad.body"; then
    echo "FAIL 错口令居然放行：$c $(cat "$dr/join-bad.body")" >>"$dr/http.log"; rc=1
  fi
  echo "退出码：$rc" >>"$dr/http.log"
  cat "$dr/http.log"
  say "[drive] 退出码 ${rc}。回包在 $dr/http.log"
  return $rc
}

# =====================================================================
# stop
# =====================================================================
cmd_stop() {
  if ! read_server_env; then say "[stop] 没有 $EV/server.env，没起过。证据没动。"; return 0; fi
  local pid="${PID:-}" pgid="${PGID:-$pid}"
  if [ -z "$pid" ] || [ -z "$(proc_cmd "$pid")" ]; then
    say "[stop] pid ${pid:-?} 已经不在。证据没动。"; return 0
  fi
  # 双保险：只关自己记下的这一棵
  local cwd; cwd="$(proc_cwd "$pid")"
  case "$cwd" in
    "$ROOT"|"$ROOT"/*) ;;
    *) say "[stop] pid $pid 的工作目录是 ${cwd}，不是这个工作树起的，不关"; return 1 ;;
  esac
  local kids; kids="$(pgrep -P "$pid" 2>/dev/null | tr '\n' ' ')"
  say "[stop] 关 pid ${pid}（子：${kids}）"
  kill -TERM -- "-$pgid" 2>/dev/null || kill -TERM "$pid" $kids 2>/dev/null
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do [ -z "$(proc_cmd "$pid")" ] && break; sleep 0.5; done
  if [ -n "$(proc_cmd "$pid")" ]; then
    say "[stop] TERM 没关掉，KILL"; kill -KILL -- "-$pgid" 2>/dev/null || kill -KILL "$pid" $kids 2>/dev/null; sleep 1
  fi
  local left
  left="$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -Fp 2>/dev/null | sed -n 's/^p//p' | sort -u | tr '\n' ' ')"
  if [ -n "$left" ]; then say "[stop] ✗ 端口 $PORT 还有进程在听：${left}（不是按名字杀，留给报告）"; return 1; fi
  { echo "[stop] $(stamp) 关了 pid=$pid port=$PORT"; } >>"$LOGS/start.log"
  say "[stop] 已关，端口 $PORT 没人听了。证据留在 $EV"
}

case "${1:-}" in
  start) cmd_start ;;
  doctor) cmd_doctor ;;
  drive) cmd_drive ;;
  stop) cmd_stop ;;
  *) say "用法：$0 start | doctor | drive | stop"; exit 64 ;;
esac
