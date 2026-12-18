# Stage 1: Install dependencies
FROM node:20-slim AS deps
WORKDIR /usr/src/app

RUN apt-get update && apt-get install -y \
    python3 \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY bot/package*.json ./bot/
COPY shared/package*.json ./shared/

WORKDIR /usr/src/app/shared
RUN npm ci

WORKDIR /usr/src/app/bot
RUN npm ci

# Stage 2: Build shared and bot
FROM node:20-slim AS builder
WORKDIR /usr/src/app

COPY --from=deps /usr/src/app/shared/node_modules ./shared/node_modules
COPY --from=deps /usr/src/app/bot/node_modules ./bot/node_modules
COPY shared ./shared
COPY bot ./bot

WORKDIR /usr/src/app/shared
RUN npm run build

WORKDIR /usr/src/app/bot
RUN npm run build
RUN npm prune --production

# Stage 3: Runtime
FROM node:20-slim AS runner
WORKDIR /usr/src/app/bot

ENV NODE_ENV=production

RUN apt-get update && apt-get install -y \
    ffmpeg \
    postgresql-client \
    curl \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd -r nodejs && useradd -r -g nodejs botuser
RUN mkdir -p /usr/src/app/bot/logs && chown -R botuser:nodejs /usr/src/app/bot

COPY --from=builder --chown=botuser:nodejs /usr/src/app/bot/package.json ./
COPY --from=builder --chown=botuser:nodejs /usr/src/app/bot/dist ./dist
COPY --from=builder --chown=botuser:nodejs /usr/src/app/bot/node_modules ./node_modules
COPY --from=builder --chown=botuser:nodejs /usr/src/app/bot/scripts ./scripts
COPY --from=builder --chown=botuser:nodejs /usr/src/app/shared/dist /usr/src/app/shared/dist
COPY --from=builder --chown=botuser:nodejs /usr/src/app/shared/package.json /usr/src/app/shared/package.json

USER botuser

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT:-3000}/health || exit 1

CMD ["npm", "run", "start:render"]
