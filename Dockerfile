FROM node:24-bookworm-slim
WORKDIR /app
RUN npm install -g pnpm@12.25.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/harness/package.json packages/harness/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --prod --filter @cocraft/server...

COPY packages packages
COPY apps/server apps/server
RUN chmod -R a+rX packages apps

ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
EXPOSE 3000
USER node
# Node runs the TypeScript sources directly (type stripping); there is no build step.
CMD ["node", "apps/server/src/main.ts"]
