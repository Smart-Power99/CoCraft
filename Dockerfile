FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN corepack enable && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production COCRAFT_MODE=hosted COCRAFT_DATA_DIR=/data PORT=4318
RUN install -d -o node -g node -m 700 /data
COPY --from=build /app/server/dist/index.mjs ./index.mjs
COPY --from=build /app/web/dist-hosted ./web/dist-hosted
COPY --from=build /app/skills ./skills
USER node
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "const origin=(process.env.COCRAFT_ORIGINS??process.env.WE_FAMILY_ORIGINS??'').split(',').map(s=>s.trim()).find(Boolean);const url=new URL(origin||'http://127.0.0.1:'+process.env.PORT);require('node:http').get({hostname:'127.0.0.1',port:process.env.PORT,path:'/api/health',headers:{Host:url.host,'X-Forwarded-Proto':url.protocol.slice(0,-1)}},(res)=>{res.resume();if(res.statusCode!==200)process.exitCode=1}).on('error',()=>{process.exitCode=1})"]
CMD ["node", "index.mjs"]
