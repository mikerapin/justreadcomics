# syntax=docker/dockerfile:1
# One file, one target per Fly app: `--target api` (no Chrome) and `--target worker` (Chrome).

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc nx.json tsconfig.json ./
COPY packages/common/package.json packages/common/
COPY packages/shared-node/package.json packages/shared-node/
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
COPY packages/worker/package.json packages/worker/
RUN npm ci --prefer-offline=false
COPY packages ./packages
RUN npx nx run-many -t build -p @justreadcomics/common @justreadcomics/shared-node @justreadcomics/server @justreadcomics/worker --output-style=static

# Production dependencies for the API's workspaces only.
FROM node:22-slim AS api-deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/common/package.json packages/common/
COPY packages/shared-node/package.json packages/shared-node/
COPY packages/server/package.json packages/server/
RUN npm ci --prefer-offline=false --omit=dev \
  -w @justreadcomics/common -w @justreadcomics/shared-node -w @justreadcomics/server

FROM node:22-slim AS api
ARG GIT_SHA=dev
ENV NODE_ENV=production SERVER_PORT=8080 GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=api-deps /app ./
COPY --from=build /app/packages/common/dist packages/common/dist
COPY --from=build /app/packages/shared-node/dist packages/shared-node/dist
COPY --from=build /app/packages/server/dist packages/server/dist
USER node
EXPOSE 8080
CMD ["node", "packages/server/dist/src/server.js"]

# The worker: batch jobs, some in headless Chrome.
FROM node:22-slim AS worker-deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY packages/common/package.json packages/common/
COPY packages/shared-node/package.json packages/shared-node/
COPY packages/worker/package.json packages/worker/
RUN npm ci --prefer-offline=false --omit=dev \
  -w @justreadcomics/common -w @justreadcomics/shared-node -w @justreadcomics/worker

FROM node:22-slim AS worker
ARG GIT_SHA=dev
ENV NODE_ENV=production PUPPETEER_CACHE_DIR=/app/.cache/puppeteer GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=worker-deps /app ./
# .npmrc's ignore-scripts skips Puppeteer's download, so install the exact chrome-headless-shell
# build this Puppeteer version names, plus its system libraries. A Puppeteer bump without a
# rebuild can't reach production: CI runs the launch check inside this image.
# Chrome for Testing has no Linux arm64 build: build this target for linux/amd64 (Fly's platform).
RUN apt-get update \
  && apt-get install -y --no-install-recommends unzip \
  && npx puppeteer browsers install chrome-headless-shell --install-deps \
  && rm -rf /var/lib/apt/lists/* \
  && chown -R node:node /app/.cache
COPY --from=build /app/packages/common/dist packages/common/dist
COPY --from=build /app/packages/shared-node/dist packages/shared-node/dist
COPY --from=build /app/packages/worker/dist packages/worker/dist
USER node
# One batch run, then exit. The scheduled machine starts it hourly.
CMD ["node", "packages/worker/dist/run.js"]
