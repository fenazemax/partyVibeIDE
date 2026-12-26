FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.24.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/server/package.json apps/server/tsconfig.json ./apps/server/

RUN pnpm install --frozen-lockfile --filter @partyvibe/shared... --filter @partyvibe/server...

COPY packages/shared/src ./packages/shared/src
COPY apps/server/src ./apps/server/src

RUN pnpm --filter @partyvibe/shared build && pnpm --filter @partyvibe/server build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4780
ENV PARTYVIBE_DATA_DIR=/data

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/server/package.json ./apps/server/
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/server/node_modules ./apps/server/node_modules

EXPOSE 4780
VOLUME ["/data"]

CMD ["node", "apps/server/dist/index.js"]
