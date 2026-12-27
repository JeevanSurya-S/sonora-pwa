# Multi-stage Dockerfile bundling Node.js 22, yt-dlp[default] (with EJS JS solver),
# bgutil-ytdlp-pot-provider==2.0.2 (Python plugin + local HTTP server on 127.0.0.1:4416), and ffmpeg.
# Hardened for Railway $1/mo free-credit efficiency (low heap cap, zero persistent volume required).

FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY server ./server

RUN npm run build

FROM node:22-slim AS pot-build
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/bgutil
RUN curl -fsSL https://github.com/Brainicism/bgutil-ytdlp-pot-provider/archive/refs/tags/2.0.2.tar.gz \
      | tar -xz --strip-components=2 -C /opt/bgutil "bgutil-ytdlp-pot-provider-2.0.2/server" \
    && npm ci --no-audit --no-fund \
    && npx tsc \
    && npm prune --omit=dev \
    && npm cache clean --force

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    NODE_OPTIONS=--max-old-space-size=256 \
    DATA_DIR=/app/data \
    YTDLP_PATH=/usr/local/bin/yt-dlp \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    YTDLP_JS_RUNTIME=node \
    FEED_MAX_AGE_HOURS=72 \
    FEED_POLL_INTERVAL_MS=300000 \
    SPONSORBLOCK_TMP_DIR=/tmp/sonora-sb-tmp

# Install ffmpeg, Python venv support, yt-dlp[default] (EJS solver), and bgutil-ytdlp-pot-provider==2.0.2 plugin
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      python3 \
      python3-venv \
      ca-certificates \
      curl \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/ytdlp-venv \
    && /opt/ytdlp-venv/bin/pip install --no-cache-dir -U pip "yt-dlp[default]" "bgutil-ytdlp-pot-provider==2.0.2" \
    && ln -s /opt/ytdlp-venv/bin/yt-dlp /usr/local/bin/yt-dlp \
    && mkdir -p /app/data /tmp/sonora-sb-tmp \
    && chown -R node:node /app/data /tmp/sonora-sb-tmp

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dist-server ./dist-server
COPY --from=pot-build --chown=node:node /opt/bgutil/package.json /opt/bgutil/package.json
COPY --from=pot-build --chown=node:node /opt/bgutil/build /opt/bgutil/build
COPY --from=pot-build --chown=node:node /opt/bgutil/node_modules /opt/bgutil/node_modules
COPY entrypoint.sh ./entrypoint.sh

RUN chmod +x /app/entrypoint.sh && chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD sh -c 'curl -fsS "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1'

CMD ["/app/entrypoint.sh"]
