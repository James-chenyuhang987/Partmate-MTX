# ── 构建前端 ──────────────────────────────────────────────────────────────────
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ── 运行时：node + Audiveris(自带 JRE) + poppler + ImageMagick ────────────────
FROM node:22-bookworm-slim
ADD https://github.com/Audiveris/audiveris/releases/download/5.11.0/Audiveris-5.11.0-ubuntu22.04-x86_64.deb /tmp/audiveris.deb
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      poppler-utils imagemagick fontconfig /tmp/audiveris.deb \
 && rm /tmp/audiveris.deb && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server/omr-server.mjs server/
COPY --from=build /app/dist dist/

ENV HOST=0.0.0.0 DIST_DIR=/app/dist
EXPOSE 8017
CMD ["node", "server/omr-server.mjs"]
