ARG DEOS_BASE_IMAGE_PREFIX
FROM --platform=linux/amd64 ${DEOS_BASE_IMAGE_PREFIX}golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS build
WORKDIR /src
COPY apps/control-plane/go.mod apps/control-plane/go.sum ./
COPY apps/control-plane/internal/cloudagent/engine internal/cloudagent/engine
COPY apps/control-plane/cmd/cloud-agent-runner cmd/cloud-agent-runner
ENV GOWORK=off CGO_ENABLED=0 GOOS=linux GOARCH=amd64
RUN go build -trimpath -ldflags="-s -w" -o /out/cloud-agent-runner ./cmd/cloud-agent-runner

FROM scratch
COPY --from=build /out/cloud-agent-runner /cloud-agent-runner
USER 65532:65532
ENTRYPOINT ["/cloud-agent-runner"]
