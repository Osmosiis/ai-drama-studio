# AI Drama Studio — API only (Fastify + Prisma). Frontend deploys separately (e.g. Vercel).
# Build from repo root:  docker build -t ai-drama-api .
# Run:  docker run --env-file .env -p 3003:3003 ai-drama-api

FROM node:22-bookworm-slim AS base

# Prisma engines need OpenSSL; slim image omits it by default.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.base.json ./
COPY packages/pipeline/package.json ./packages/pipeline/
COPY packages/contracts/package.json ./packages/contracts/
COPY backend/package.json ./backend/
COPY prisma ./prisma

COPY packages/pipeline ./packages/pipeline
COPY packages/contracts ./packages/contracts
COPY backend ./backend

RUN pnpm install --frozen-lockfile

RUN pnpm exec prisma generate
# Pipeline first — @ai-drama/contracts imports @ai-drama/pipeline
RUN pnpm --filter @ai-drama/pipeline build
RUN pnpm --filter @ai-drama/contracts build
RUN pnpm --filter @ai-drama/api build

COPY docker-entrypoint.sh /app/docker-entrypoint.sh
# Strip Windows CRLF so shebang/interpreter paths resolve (avoids "no such file or directory")
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh && chmod +x /app/docker-entrypoint.sh

ENV NODE_ENV=production
EXPOSE 3003

# Invoke via /bin/sh so we don't rely on kernel shebang parsing (also CRLF-safe after sed)
ENTRYPOINT ["/bin/sh", "/app/docker-entrypoint.sh"]
