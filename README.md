# 私家小馆（home-kitchen）

家庭厨房小程序：食客点菜 → 大厨「一页三联动」接单（菜单备注 + 图文菜谱 + 仓库已有/缺口）→ 四维趣味支付（金币 / 拥抱 / 亲吻 / 睡觉）与顾客账单。设计权威源：`docs/superpowers/specs/2026-12-17-home-kitchen-design.md`（v2）。

## 本地启动

```bash
npm --prefix server ci            # 安装依赖并生成 Prisma Client
cp server/.env.example server/.env  # 填 JWT_SECRET / FAMILY_JOIN_PASSCODE；本地联调可开 DEV_MOCK_WX_LOGIN=true
npm --prefix server run db:migrate   # 空库建表（首次）
npm --prefix server run dev          # http://127.0.0.1:3100/api/v1/health
```

全量门禁：`./scripts/fac-check.sh`（Prisma 生成 + `tsc --noEmit` + Vitest + 小程序 `tsc --noEmit` + 共享常量/图标一致性）。

## 环境变量（`server/.env.example`）

| 变量 | 说明 |
|---|---|
| `PORT` / `HOST` | 监听端口/地址，默认 `3100` / `127.0.0.1` |
| `NODE_ENV` | `production` 时不启动测试态行为 |
| `DATABASE_URL` | `file:` 形式；相对路径以 `server/prisma/` 为基准。运行库 `data/kitchen.db` 不入 Git |
| `JWT_SECRET` | 至少 16 位随机串 |
| `FAMILY_JOIN_PASSCODE` | 家庭入驻口令 |
| `DEV_MOCK_WX_LOGIN` | `true` 时不连微信，按 login code 映射测试 openid（仅本地） |
| `DEV_ALLOW_SELF_VERIFY` | `true` 时允许自己核销自己欠的账单（仅本地单账号联调；**线上必须 false**） |
| `WX_APPID` / `WX_APPSECRET` | 微信小程序（`DEV_MOCK_WX_LOGIN=false` 时必填） |
| `UPLOAD_DIR` | 图片上传目录，默认仓库根 `uploads/` |
| `TZ` | 业务时区，固定 `Asia/Shanghai`（每日领币按东八区自然日） |

## AWS `xiaofan.store` 单机部署（Docker + Nginx）

1. 服务器装 Docker 与 Nginx：`sudo apt-get install -y docker.io nginx`；克隆本仓库到 `/opt/home-kitchen`。
2. `cp server/.env.example server/.env`，填好 `JWT_SECRET`、`FAMILY_JOIN_PASSCODE`、`WX_APPID/WX_APPSECRET`，`DEV_MOCK_WX_LOGIN=false`、`DEV_ALLOW_SELF_VERIFY=false`。
3. 首次启动（自动跑迁移、建 `uploads/`）：`sudo docker compose -f deploy/docker-compose.yml up -d --build`，日志 `docker logs -f home-kitchen`。
4. Nginx：`sudo cp deploy/nginx.home-kitchen.conf /etc/nginx/sites-available/home-kitchen.conf`，按需改 `alias` 指向 `/opt/home-kitchen/uploads/`，`sudo certbot --nginx -d xiaofan.store` 签证书，`sudo nginx -t && sudo systemctl reload nginx`。
5. 验证：`curl -s https://xiaofan.store/api/v1/health` 回 `{"ok":true,...}`；容器自带 `HEALTHCHECK` 打 `/api/v1/health`。

`docker-compose.yml` 只绑 `127.0.0.1:3100`，由 Nginx 反代 `/api/`；`/uploads/` 由 Nginx 直接静态托管并强缓存；`client_max_body_size 12m`。

## 14 天定时热备

`deploy/backup.sh [源库] [备份目录] [保留天数]`：对 WAL 库用 `VACUUM INTO` 做在线一致快照（写入不中断），落盘后校验 `PRAGMA integrity_check = ok`，只保留最近 14 天。

```bash
sudo crontab -e
# 每天 03:30 备份
30 3 * * * /opt/home-kitchen/deploy/backup.sh /opt/home-kitchen/data/kitchen.db /opt/home-kitchen/backups 14 >> /opt/home-kitchen/backups/backup.log 2>&1
```

恢复：`cp backups/kitchen-<时间>.db data/kitchen.db && rm -f data/kitchen.db-wal data/kitchen.db-shm`，然后重启容器。备份目录 `backups/` 已 gitignore，不要推到公开仓库。

## Git 托管的菜单与食材库

菜单/菜谱/原材料字典（不含私人订单与账单）纳入 Git：`data/catalog.json`（可读）+ `data/catalog.db`。

```bash
npm --prefix server run db:export-catalog   # 从运行库导出到 data/catalog.json / catalog.db（产物字节稳定，便于审查 diff）
npm --prefix server run db:import-catalog   # 部署/新环境首次启动前，把 Git 里的目录导入运行库
```

AWS 上更新菜单：本地改完 `db:export-catalog` → 提交 → 服务器 `git pull && npm --prefix server run db:import-catalog`（或进容器执行同一脚本）→ 重启容器。

## 微信体验版

1. 微信开发者工具导入 `miniprogram/`，AppID 填 `server/.env` 里的 `WX_APPID`。
2. 小程序后台 → 开发管理 → 服务器域名：`https://xiaofan.store` 加入 **request 合法域名** 与 **uploadFile/downloadFile 合法域名**（体验版必须 HTTPS、已备案）。
3. 接口地址默认 `https://xiaofan.store/api/v1`；本地联调在「入驻」页改成 `http://127.0.0.1:3100/api/v1` 并勾选「不校验合法域名」。
4. 上传体验版前：`npm --prefix miniprogram run typecheck` 通过。
