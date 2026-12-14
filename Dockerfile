# syntax=docker/dockerfile:1

# Build stage always runs on the builder's native platform: the output (JS/CSS) is
# platform independent, and esbuild/vite crash under QEMU emulation when cross-building.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY server server
COPY web web
RUN npm run build --workspaces --if-present

# Production dependencies, installed for the target platform (all pure JS today).
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev -w server --include-workspace-root

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3200 \
    STATIC_DIR=/app/public
WORKDIR /app
COPY --from=deps --chown=node:node /app/package.json ./package.json
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server/package.json ./server/package.json
COPY --from=build --chown=node:node /app/server/dist ./server/dist
# runMigrations resolves ../../migrations relative to dist/session, so it must sit beside dist/
COPY --from=build --chown=node:node /app/server/migrations ./server/migrations
COPY --from=build --chown=node:node /app/web/dist ./public
USER node
EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3200/admin/health || exit 1
CMD ["node", "server/dist/main.js"]
