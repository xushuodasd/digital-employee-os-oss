# Production multi-stage image for agentd.
# Build from the repository root:
#   docker build -f deploy/images/agentd.Dockerfile -t deos/agentd:dev .
# Or with nerdctl/buildkit:
#   nerdctl build -f deploy/images/agentd.Dockerfile -t deos/agentd:dev .
# Override GO_IMAGE if the pinned patch tag is not available in the registry.
ARG GO_IMAGE=golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d
FROM ${GO_IMAGE} AS build
WORKDIR /src
COPY apps/agentd/go.mod ./
COPY apps/agentd/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/agentd ./cmd/agentd

FROM scratch
COPY --from=build /out/agentd /agentd
USER 65532:65532
ENTRYPOINT ["/agentd"]
CMD ["-config", "/etc/deos/agentd.json"]
