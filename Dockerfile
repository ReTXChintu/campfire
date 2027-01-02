# Campfire as one image with two parts: the backend (the default command) and the
# web server (node apps/frontend/serve.mjs). GitHub builds it
# (.github/workflows/image.yml), never the server. Nothing secret goes in:
# settings are given when it starts, and the artwork, seek previews, request
# images and app downloads live in /data, outside it.
FROM node:24-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json ./apps/frontend/

FROM base AS build
RUN npm ci --no-audit --no-fund
COPY apps/backend ./apps/backend
COPY apps/frontend ./apps/frontend
# Baked into the pages, so they are decided here and not when the container starts.
ARG VITE_API_URL
ARG VITE_API_URL_HTTPS
ARG VITE_MOBILE_APP_DOWNLOAD_URL=/Campfire.apk
ARG VITE_DESKTOP_APP_DOWNLOAD_URL=/Campfire.exe
RUN test -n "$VITE_API_URL" && npm run build

FROM base AS packages
# npm puts a package in an app's own folder when another part wants a different version of it.
RUN npm ci --no-audit --no-fund --omit=dev --workspace apps/backend --workspace apps/frontend \
  && mkdir -p apps/backend/node_modules apps/frontend/node_modules

# Ubuntu 24.04 for its ffmpeg 6.1, the version Campfire's remuxing was made and tested with.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tini ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=base /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production FFMPEG_PATH=/usr/bin/ffmpeg FFPROBE_PATH=/usr/bin/ffprobe \
  ARTWORK_DIR=/data/artwork TRICKPLAY_DIR=/data/trickplay RENDITIONS_DIR=/data/renditions REQUEST_IMAGES_DIR=/data/request-images \
  DRIVE_EDGES_DIR=/data/drive-edges \
  DOWNLOADS_DIR=/data/releases
WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
COPY --from=packages /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=packages /app/apps/frontend/node_modules ./apps/frontend/node_modules
COPY --from=build /app/apps/backend/dist ./apps/backend/dist
COPY --from=build /app/apps/frontend/dist ./apps/frontend/dist
COPY apps/backend/package.json ./apps/backend/
COPY apps/frontend/package.json apps/frontend/serve.mjs ./apps/frontend/
# tini passes a stop on to node, which as a container's first process would ignore it.
ENTRYPOINT ["tini", "--"]
CMD ["node", "apps/backend/dist/index.js"]
