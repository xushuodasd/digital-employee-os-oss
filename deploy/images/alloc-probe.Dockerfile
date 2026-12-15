# OOM probe image for container density tests. Build context must contain the
# Linux "alloc" helper (built from apps/node-agent/internal/runtime/testdata/alloc).
FROM scratch
COPY alloc /alloc
USER 65532:65532
ENTRYPOINT ["/alloc"]
