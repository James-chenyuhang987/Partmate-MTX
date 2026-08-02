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
# deb 的 postinst 在无桌面容器里必挂（xdg-desktop-menu exit 3）——
# 用 dpkg -x 直接解包（不执行脚本），运行库按 deb 的 Depends 手动装
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      poppler-utils imagemagick fontconfig unzip \
      libasound2 libbsd0 libmd0 libx11-6 libxau6 libxcb1 libxdmcp6 \
      libxext6 libxi6 libxrender1 libxtst6 zlib1g libgtk-3-0 \
 && dpkg -x /tmp/audiveris.deb / \
 && rm /tmp/audiveris.deb && rm -rf /var/lib/apt/lists/* \
 # 单用途容器：放开 ImageMagick 的保守资源策略（上传大小由应用层限制）
 && rm -f /etc/ImageMagick-6/policy.xml

# OCR 语言包（歌词识别）：英文 + 简中
ADD https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata /usr/share/tessdata/eng.traineddata
ADD https://github.com/tesseract-ocr/tessdata_fast/raw/main/chi_sim.traineddata /usr/share/tessdata/chi_sim.traineddata
ENV TESSDATA_PREFIX=/usr/share/tessdata

WORKDIR /app
# 整个 server 目录（曾因只 COPY 单文件，新增模块进不去镜像导致容器起不来）
COPY server/ server/
COPY --from=build /app/dist dist/

ENV HOST=0.0.0.0 DIST_DIR=/app/dist
EXPOSE 8017
CMD ["node", "server/omr-server.mjs"]
