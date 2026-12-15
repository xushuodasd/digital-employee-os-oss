ARG DEOS_BASE_IMAGE_PREFIX

FROM ${DEOS_BASE_IMAGE_PREFIX}node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS node

FROM ${DEOS_BASE_IMAGE_PREFIX}alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2

COPY --from=node /usr/local/bin/node /usr/local/bin/node

RUN apk upgrade --no-cache \
    && apk add --no-cache bash socat ttyd=1.7.7-r0 libstdc++ \
    && addgroup -g 65532 workspace \
    && adduser -D -H -h /workspace -s /bin/bash -u 65532 -G workspace workspace

ENV HOME=/workspace
WORKDIR /workspace
USER 65532:65532
ENTRYPOINT ["ttyd", "--debug", "3", "--interface", "127.0.0.1", "--port", "7681", "--base-path", "/__deos_terminal", "--check-origin", "--writable", "--max-clients", "1", "/bin/bash"]
