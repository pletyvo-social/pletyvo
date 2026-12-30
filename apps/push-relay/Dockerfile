# syntax=docker/dockerfile:1
#
# The push relay's image. Build from the repository root, which holds the pnpm
# workspace and its lockfile:
#
#   docker build -f apps/push-relay/Dockerfile -t pletyvo-push-relay .
#
# Node runs the TypeScript source as it is, under tini as an unprivileged
# user. The relay writes nothing to disk. How to run it: README.md.

# Keep in step with .nvmrc.
ARG NODE_VERSION=26

# On the builder's own platform: what it makes is plain JavaScript and
# TypeScript, the same for every one.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS build
WORKDIR /repo
# pnpm at the version package.json's packageManager names (Node 25+ has no corepack).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global --no-fund --no-audit \
      "$(node -p "require('./package.json').packageManager")"
COPY apps/push-relay/ apps/push-relay/
# The install stops the build when the lockfile is out of step with
# package.json; deploy wouldn't notice. Then the relay alone with its
# production dependencies, ready to copy.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --prod --filter push-relay --store-dir /pnpm-store \
 && pnpm --filter push-relay deploy --prod --store-dir /pnpm-store /out

FROM node:${NODE_VERSION}-alpine
LABEL org.opencontainers.image.title="Pletyvo push relay" \
      org.opencontainers.image.source="https://github.com/pletyvo-social/pletyvo" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
# tini runs as PID 1: it forwards SIGTERM to node, which answers the pushes it
# has and stops.
# npm, npx and yarn aren't needed to run it: one less thing to patch.
RUN apk add --no-cache tini \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn*
ENV NODE_ENV=production
WORKDIR /app
# Owned by root: the relay can't change its own code.
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/src ./src
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8080}/health" || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/main.ts"]
