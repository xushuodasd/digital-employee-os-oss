# 加固版 Postgres：用 Go 1.27.5 重建 gosu，消除官方镜像内嵌旧 Go 标准库漏洞。
# 默认使用官方镜像；受限网络可通过 --build-arg 指向镜像代理。
# 注意：最终镜像不声明非 root USER，因为官方入口脚本需要 root 初始化数据目录后
# 再用 gosu 降权到 postgres。Trivy DS-0002 已在 .trivyignore.yaml 中按文件精确豁免。
ARG GO_IMAGE=golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d
ARG POSTGRES_IMAGE=postgres:16-bookworm@sha256:cd0e9518bda5f2ea667ff84d22795d089720c883f288e215d97ce57437e8ef37

FROM ${GO_IMAGE} AS gosu
ARG GOSU_VERSION=1.20
ARG GOSU_REPO=https://github.com/tianon/gosu.git
ARG GOPROXY=https://proxy.golang.org,direct
ENV GOPROXY=${GOPROXY}
RUN command -v git >/dev/null || apk add --no-cache git
WORKDIR /src
RUN git clone --depth 1 --branch ${GOSU_VERSION} ${GOSU_REPO} .
# Go advisory GO-2026-5024 (CVE-2026-39824) was fixed in x/sys v0.44.0.
RUN go get golang.org/x/sys@v0.44.0 \
    && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/gosu .

FROM ${POSTGRES_IMAGE}
# Bookworm security provides updates for CVE-2025-6020, CVE-2026-124851,
# CVE-2026-53613 and CVE-2026-136270.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --only-upgrade \
        libpam-modules libpam-modules-bin libpam-runtime libpam0g \
        libzstd1 zstd zlib1g \
        libc6 libc-bin libc-l10n locales \
        util-linux util-linux-extra bsdutils mount \
        libblkid1 libfdisk1 libmount1 libsmartcols1 libuuid1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=gosu /out/gosu /usr/local/bin/gosu
RUN chmod 0755 /usr/local/bin/gosu
