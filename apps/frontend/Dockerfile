# syntax=docker/dockerfile:1
#
# The web app's image. Build from the repository root, which holds the pnpm
# workspace and its lockfile:
#
#   docker build -f apps/frontend/Dockerfile -t pletyvo-frontend .
#
# The built app is static files, served by nginx as an unprivileged user on
# port 8080. The reverse proxy in front sends /api, /media and federation to
# the backend (apps/backend) and everything else here: docs/self-hosting/.

# Keep in step with .nvmrc.
ARG NODE_VERSION=26

# On the builder's own platform: the output is the same static files for
# every one, so a multi-platform build (release-images.yml) runs it once,
# without emulation.
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS build
WORKDIR /repo
# pnpm at the version package.json's packageManager names (Node 25+ has no corepack).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global --no-fund --no-audit \
      "$(node -p "require('./package.json').packageManager")"
COPY apps/frontend/package.json apps/frontend/
# The workspace packages the app is made of, taken as TypeScript source:
# their manifests for the install, their code for the build.
COPY packages/api-client/package.json packages/api-client/
COPY packages/core/package.json packages/core/
COPY packages/e2ee/package.json packages/e2ee/
COPY packages/i18n/package.json packages/i18n/
COPY packages/types/package.json packages/types/
# Dependencies first, so a source change doesn't download them again.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --filter frontend... --store-dir /pnpm-store
COPY packages/ packages/
COPY apps/frontend/ apps/frontend/
RUN pnpm --filter frontend build

# Listens on 8080, runs as uid 101, writes only to /tmp (pid file, buffers).
FROM nginxinc/nginx-unprivileged:stable-alpine
LABEL org.opencontainers.image.title="Pletyvo web app" \
      org.opencontainers.image.source="https://github.com/pletyvo-social/pletyvo" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
COPY apps/frontend/nginx.conf /etc/nginx/conf.d/default.conf
# Owned by root: nginx can't change what it serves.
COPY --from=build /repo/apps/frontend/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
