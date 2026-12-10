FROM node:24-bookworm-slim AS web-build
WORKDIR /app
RUN npm install -g pnpm@12.25.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @cocraft/web...
COPY tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY apps/web apps/web
RUN pnpm --filter @cocraft/web build

FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install -g pnpm@12.25.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/harness/package.json packages/harness/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --prod --filter @cocraft/server...

COPY packages packages
COPY apps/server apps/server
COPY --from=web-build /app/apps/web/dist apps/web/dist
RUN chmod -R a+rX packages apps

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
EXPOSE 3000
USER node
# Node runs the TypeScript sources directly (type stripping); there is no build step.
CMD ["node", "apps/server/src/main.ts"]
