FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# SITE_PUBLIC_DIR：发布包内为 public；在源码主目录直接构建时为 sites/<siteId>/public。
ARG SITE_PUBLIC_DIR=public
ARG SITE_ID=lin-haoming
ENV SITE_ID=${SITE_ID}

COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node sites ./sites
COPY --chown=node:node ${SITE_PUBLIC_DIR} ./public
COPY --chown=node:node deploy ./deploy

# 构建时现场生成 v4 初始种子库（无管理员、带站点身份标记），不再依赖 Git 外的二进制 seed 文件。
RUN mkdir -p /app/storage \
    && node scripts/init-seed-db.mjs /app/storage/tickets.sqlite3 --force \
    && rm -f /app/storage/tickets.sqlite3-wal /app/storage/tickets.sqlite3-shm \
    && chown -R node:node /app/storage /app/public /app/sites /app/src /app/scripts /app/deploy

USER node
EXPOSE 3000
VOLUME ["/app/storage"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "src/server.mjs"]
