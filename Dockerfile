# syntax=docker/dockerfile:1
# One file, one target per Fly app: `--target api` (no Chrome).

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc nx.json tsconfig.json ./
COPY packages/common/package.json packages/common/
COPY packages/shared-node/package.json packages/shared-node/
COPY packages/server/package.json packages/server/
COPY packages/scraper/package.json packages/scraper/
COPY packages/client/package.json packages/client/
RUN npm ci --prefer-offline=false
COPY packages ./packages
RUN npx nx run-many -t build -p @justreadcomics/common @justreadcomics/shared-node @justreadcomics/server --output-style=static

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
ENV NODE_ENV=production SERVER_PORT=8080
WORKDIR /app
COPY --from=api-deps /app ./
COPY --from=build /app/packages/common/dist packages/common/dist
COPY --from=build /app/packages/shared-node/dist packages/shared-node/dist
COPY --from=build /app/packages/server/dist packages/server/dist
USER node
EXPOSE 8080
CMD ["node", "packages/server/dist/src/server.js"]
