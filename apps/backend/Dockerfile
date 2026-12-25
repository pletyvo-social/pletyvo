# syntax=docker/dockerfile:1
#
# The backend's image. Build from the repository root, which holds the pnpm
# workspace and its lockfile:
#
#   docker build -f apps/backend/Dockerfile -t pletyvo-backend .
#
# The web app gets an image of its own (apps/frontend). Runs `node dist/main.js`
# under tini as an unprivileged user; uploads go to /app/var/media (a volume)
# unless MEDIA_STORAGE=s3. Migrations are a release step, with the same image:
#
#   node node_modules/typeorm/cli.js -d dist/database/data-source.js migration:run
#
# Self-hosting guide: docs/self-hosting/ in the repository.

# Keep in step with .nvmrc.
ARG NODE_VERSION=26

# On the target platform, not the builder's: the install fetches sharp's
# native binaries for it. A multi-platform build (release-images.yml) runs
# this stage once per platform.
FROM node:${NODE_VERSION}-alpine AS build
WORKDIR /repo
# pnpm at the version package.json's packageManager names (Node 25+ has no corepack).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global --no-fund --no-audit \
      "$(node -p "require('./package.json').packageManager")"
COPY apps/backend/package.json apps/backend/
# A workspace dependency of the tests (never in the image): the frozen
# lockfile names it, so its manifest has to be there for the install.
COPY packages/e2ee/package.json packages/e2ee/
# Dependencies first, so a source change doesn't download them again.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --filter backend... --store-dir /pnpm-store
COPY apps/backend/ apps/backend/
RUN pnpm --filter backend build
# The backend alone with its production dependencies, ready to copy.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm --filter backend deploy --prod --store-dir /pnpm-store /out

FROM node:${NODE_VERSION}-alpine
LABEL org.opencontainers.image.title="Pletyvo backend" \
      org.opencontainers.image.source="https://github.com/pletyvo-social/pletyvo" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
# tini runs as PID 1: it forwards SIGTERM to node, which then shuts down
# cleanly (enableShutdownHooks: the queue drains, connections close), and it
# reaps zombie processes.
# npm, npx and yarn aren't needed to run the app: one less thing to patch.
# ffmpeg checks and converts the videos of posts.
RUN apk add --no-cache tini ffmpeg \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn*
ENV NODE_ENV=production
WORKDIR /app
# Owned by root: the app can't change its own code.
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
# Local media storage, MEDIA_DIR's default; mount a volume here.
# MEDIA_WORK_DIR's default: photos and videos while they are processed.
RUN mkdir -p var/media var/work && chown node:node var/media var/work
VOLUME ["/app/var/media", "/app/var/work"]
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/api/v1/health" || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
