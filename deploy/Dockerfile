# 私家小馆后端：Node 20 Debian slim 多阶段构建（Prisma + Sharp 原生依赖），非 root 运行，内置健康检查。
FROM node:20-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY server/package.json server/package-lock.json ./
RUN npm ci --ignore-scripts
COPY server/tsconfig.json ./
COPY server/prisma ./prisma
COPY server/src ./src
COPY shared ../shared
RUN npx prisma generate && npx tsc --noEmit

FROM node:20-bookworm-slim
ENV NODE_ENV=production PORT=3100 HOST=0.0.0.0
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system app && useradd --system --gid app --home /app app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY server/prisma ./prisma
COPY server/src ./src
COPY server/scripts ./scripts
COPY ../shared ../shared
COPY data ./data
RUN mkdir -p /data/uploads && chown -R app:app /app /data
USER app
ENV DATABASE_URL="file:/data/kitchen.db" UPLOAD_DIR=/data/uploads TZ=Asia/Shanghai
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3100)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "src/server.ts"]
