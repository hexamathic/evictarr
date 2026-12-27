# syntax=docker/dockerfile:1

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN npm install -g pnpm@10 \
 && apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
ARG VERSION=dev
ENV EVICTARR_VERSION=${VERSION}
RUN pnpm build \
 && pnpm --filter @evictarr/server deploy --prod --legacy /out \
 && cp -r apps/server/dist /out/dist

FROM node:${NODE_VERSION}-bookworm-slim
ARG VERSION=dev
LABEL org.opencontainers.image.title="Evictarr" \
      org.opencontainers.image.description="Finds media that should be deleted from Sonarr, Radarr and Plex" \
      org.opencontainers.image.licenses="GPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/hexamathic/evictarr" \
      org.opencontainers.image.version="${VERSION}"
RUN apt-get update && apt-get install -y --no-install-recommends tzdata gosu \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    EVICTARR_CONFIG_DIR=/config \
    EVICTARR_VERSION=${VERSION} \
    PUID=1000 PGID=1000 TZ=Etc/UTC
WORKDIR /app
COPY --from=build /out /app
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh && mkdir -p /config
VOLUME /config
EXPOSE 7474
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:${EVICTARR_PORT:-7474}/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "dist/index.js"]
