ARG DEOS_BASE_IMAGE_PREFIX
FROM ${DEOS_BASE_IMAGE_PREFIX}node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS node
FROM ${DEOS_BASE_IMAGE_PREFIX}golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS build
ARG GOPROXY=https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}
WORKDIR /src
COPY go.work ./
COPY apps/control-plane/go.* apps/control-plane/
COPY apps/ai-gateway/go.* apps/ai-gateway/
COPY apps/node-agent/go.* apps/node-agent/
COPY apps/agentd/go.* apps/agentd/
RUN go mod download
COPY apps/control-plane apps/control-plane
COPY apps/ai-gateway apps/ai-gateway
COPY apps/node-agent apps/node-agent
ENV CGO_ENABLED=0
ARG DEOS_BUILD_VERSION=dev
ARG DEOS_BUILD_COMMIT=unknown
RUN go build -trimpath -ldflags="-s -w -X github.com/deos/control-plane/internal/buildinfo.Version=${DEOS_BUILD_VERSION} -X github.com/deos/control-plane/internal/buildinfo.Commit=${DEOS_BUILD_COMMIT}" -o /out/control-plane ./apps/control-plane/cmd/server && \
    go build -trimpath -o /out/migrate ./apps/control-plane/cmd/migrate && \
    go build -trimpath -o /out/bootstrap ./apps/control-plane/cmd/bootstrap && \
    go build -trimpath -o /out/qiyao-worker ./apps/control-plane/cmd/qiyao-worker && \
    go build -trimpath -o /out/cloud-agent-worker ./apps/control-plane/cmd/cloud-agent-worker && \
    go build -trimpath -o /out/ai-gateway ./apps/ai-gateway/cmd/server && \
    go build -trimpath -ldflags="-s -w" -o /out/node-agent ./apps/node-agent/cmd/node-agent

FROM ${DEOS_BASE_IMAGE_PREFIX}alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 AS runtime-fetch
RUN apk add --no-cache curl \
    && mkdir -p /out/cni \
    && curl -4 -fsSL -o /tmp/nerdctl.tar.gz https://github.com/containerd/nerdctl/releases/download/v2.4.3/nerdctl-2.4.3-linux-amd64.tar.gz \
    && curl -4 -fsSL -o /tmp/cni-plugins.tgz https://github.com/containernetworking/plugins/releases/download/v1.10.0/cni-plugins-linux-amd64-v1.10.0.tgz \
    && echo "d1a82bae6efc4f69bc00e891d958ff7b477b51d4b3c07ea257c00f35acfa1ddd  /tmp/nerdctl.tar.gz" | sha256sum -c - \
    && echo "ce8603d6a1bd448efba5bd6dc44f38dce349f821aa57e1bb354b52628ebf1853  /tmp/cni-plugins.tgz" | sha256sum -c - \
    && tar -xzf /tmp/nerdctl.tar.gz -C /out nerdctl \
    && tar -xzf /tmp/cni-plugins.tgz -C /out/cni

FROM ${DEOS_BASE_IMAGE_PREFIX}debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
# Bookworm security provides updates for CVE-2026-53613 and CVE-2026-136270.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && apt-get install -y --no-install-recommends --only-upgrade \
        libpam-modules libpam-modules-bin libpam-runtime libpam0g libzstd1 zlib1g \
        libc6 libc-bin \
        util-linux util-linux-extra bsdutils mount \
        libblkid1 libfdisk1 libmount1 libsmartcols1 libuuid1 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o 65532 -g 65532 /var/lib/deos-gateway
COPY --from=build /out/ /usr/local/bin/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/LICENSE /usr/local/share/doc/node/LICENSE
COPY --from=runtime-fetch /out/nerdctl /usr/local/lib/deos/workspace-runtime/nerdctl
COPY --from=runtime-fetch /out/cni/ /usr/local/lib/deos/workspace-runtime/cni/
COPY --from=build /out/node-agent /usr/local/lib/deos/workspace-runtime/node-agent
USER 65532:65532
