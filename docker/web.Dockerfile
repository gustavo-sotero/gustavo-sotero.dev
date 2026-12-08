# Stage 1: Build Next.js app
FROM oven/bun:1.4.5-slim AS builder
WORKDIR /app

# NEXT_PUBLIC_* vars are baked into the Next.js bundle at build time.
# Pass them via --build-arg in CI/CD when the image must embed real public URLs.
# The Bun build wrapper still provides smoke-build defaults for missing values,
# so keep runtime-only secrets out of the builder stage.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_S3_PUBLIC_DOMAIN
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY
ENV NEXT_PUBLIC_S3_PUBLIC_DOMAIN=$NEXT_PUBLIC_S3_PUBLIC_DOMAIN

COPY package.json bun.lock ./
COPY tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/worker/package.json ./apps/worker/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
COPY scripts ./scripts/

RUN bun install --frozen-lockfile

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

# Keep the public directory materialized in the image even when the repo
# has no checked-in public assets yet.
RUN mkdir -p /app/apps/web/public

ENV NODE_ENV=production
RUN cd apps/web && bun run build

# Stage 2: Runtime (standalone, Node 22)
# Next.js standalone output is officially supported on Node; Bun stays the
# build/dev runtime. Node also gives us a predictable heap ceiling for counting
# against the container's cgroup memory limit.
FROM node:22-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3001
ENV HOSTNAME=0.0.0.0
ENV NODE_OPTIONS=--max-old-space-size=1024

# Install curl (required by the Docker health check)
RUN apt-get update && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*

# Copy Next.js standalone output
COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./apps/web/public

# Next's image optimizer loads `sharp` through a dynamic require, so file tracing
# keeps the package in the Bun store without recreating the workspace symlink.
# Restore it so `require('sharp')` resolves from the standalone server.
RUN ln -sfn /app/node_modules/.bun/sharp@*/node_modules/sharp /app/node_modules/sharp

# Next standalone output nests the executable server under apps/web.
WORKDIR /app/apps/web

USER node

EXPOSE 3001

CMD ["node", "server.js"]
