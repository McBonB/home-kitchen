# 私家小馆后端：Node 20 Debian slim 多阶段构建（Prisma + Sharp 原生依赖），非 root 运行，内置健康检查。
# 构建上下文是仓库根目录（见 docker-compose.yml 的 context: ..），所有 COPY 都用相对仓库根的路径，不用 ../。
# 镜像内保持仓库布局 /app/{server,shared,data}：server 代码用 ../../../../shared 引常量、REPO_ROOT/data 找 catalog，路径全部自洽。
FROM node:20-bookworm-slim AS build
WORKDIR /app/server
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./
RUN npm ci --ignore-scripts
COPY server/tsconfig.json ./
COPY server/prisma ./prisma
COPY server/src ./src
COPY shared /app/shared
RUN npx prisma generate && npx tsc --noEmit

FROM node:20-bookworm-slim
ENV NODE_ENV=production PORT=3100 HOST=0.0.0.0
WORKDIR /app/server
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/package.json ./
COPY server/prisma ./prisma
COPY server/src ./src
COPY server/scripts ./scripts
COPY shared /app/shared
COPY data/catalog.json data/catalog.db /app/data/
RUN mkdir -p /data/uploads && chown -R app:app /app /data
USER app
ENV DATABASE_URL="file:/data/kitchen.db" UPLOAD_DIR=/data/uploads TZ=Asia/Shanghai
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3100)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# 工作目录 /app/server
CMD ["node", "--import", "tsx", "src/server.ts"]
