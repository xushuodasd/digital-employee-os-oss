ARG DEOS_BASE_IMAGE_PREFIX
FROM ${DEOS_BASE_IMAGE_PREFIX}node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/shell/package.json apps/shell/
COPY packages/contracts/package.json packages/contracts/
COPY packages/tokens/package.json packages/tokens/
COPY packages/ui/package.json packages/ui/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY apps/shell apps/shell
COPY packages packages
RUN npm run build

FROM ${DEOS_BASE_IMAGE_PREFIX}caddy:2.11.9-builder-alpine@sha256:86e132d1d6db8850352b2dbc15f82a4cb25363ac305ee41e11405873e5931f37 AS caddy-build
# Caddy 2.11.9 embeds x/net before the GO-2026-6860 fix.
# It also embeds unsupported go-jose/v3 3.0.5. Upstream PR #8368 (31f9f0c)
# removes v3 through dependency updates, but no Caddy tag contains them yet.
# Pin the exact go.mod versions from that commit. v3 imports cannot be
# redirected to the v4 module, so go-jose/v4 is only matched to the PR.
# Drop these once a tagged Caddy release carries the fix.
RUN xcaddy build v2.11.9 --output /usr/bin/caddy \
    --replace golang.org/x/net=golang.org/x/net@v0.62.0 \
    --replace github.com/smallstep/certificates=github.com/smallstep/certificates@v0.30.3-0.20261105213751-6d5a251fbe01 \
    --replace go.step.sm/crypto=go.step.sm/crypto@v0.92.0 \
    --replace github.com/go-jose/go-jose/v4=github.com/go-jose/go-jose/v4@v4.1.9 \
    --replace github.com/klauspost/compress=github.com/klauspost/compress@v1.20.3

FROM ${DEOS_BASE_IMAGE_PREFIX}caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY --from=caddy-build /usr/bin/caddy /usr/bin/caddy
COPY --chown=65532:65532 deploy/cloud/Caddyfile deploy/cloud/Caddyfile.public-ip deploy/cloud/routes.caddy /etc/caddy/
COPY --from=build --chown=65532:65532 /src/apps/shell/dist /srv
# Alpine 3.24 ships OpenSSL 3.5.9-r0; CVE-2026-124709 is fixed in 3.5.9-r2.
# BusyBox 1.37.0-r31 ships with CVE-2026-140044; the fix is in 1.37.0-r32.
RUN apk upgrade --no-cache libcrypto3 libssl3 busybox busybox-binsh ssl_client
RUN chown -R 65532:65532 /data /config
USER 65532:65532
