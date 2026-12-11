# Caddy with CrowdSec's bouncer built in: the stock image has no plugins.
# Each release pushes it as ghcr.io/<owner>/pletyvo-caddy
# (.github/workflows/release-images.yml). To build it yourself:
# `docker compose build caddy`, or `podman build -t
# ghcr.io/pletyvo-social/pletyvo-caddy:latest apps/backend/deploy/caddy`.
#
# The bouncer's version below isn't followed by Dependabot: bump it by hand
# (https://github.com/hslatman/caddy-crowdsec-bouncer/releases).

# Compiled on the build machine for the target platform, so an arm64 image
# needs no emulation.
FROM --platform=$BUILDPLATFORM caddy:2.11-builder AS builder
ARG TARGETOS
ARG TARGETARCH
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH xcaddy build \
    --with github.com/hslatman/caddy-crowdsec-bouncer/http@v0.15.1

FROM caddy:2.11
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
