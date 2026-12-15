ARG DEOS_BASE_IMAGE_PREFIX
FROM ${DEOS_BASE_IMAGE_PREFIX}golang:1.27.5-bookworm@sha256:d4287285014a0f2664e06158c254c19ac707abbdc2120e66cf6a5b6b6d29ed8f AS build
WORKDIR /src
COPY apps/control-plane/go.mod apps/control-plane/go.sum ./
COPY apps/control-plane/internal/briefworker internal/briefworker
COPY apps/control-plane/cmd/brief-worker cmd/brief-worker
ENV GOWORK=off CGO_ENABLED=0
RUN go build -trimpath -ldflags="-s -w" -o /out/brief-worker ./cmd/brief-worker

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/brief-worker /brief-worker
USER 65532:65532
ENTRYPOINT ["/brief-worker"]
CMD ["work"]
