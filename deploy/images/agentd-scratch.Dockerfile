# Offline image used by deploy/scripts/linux-container-density.sh and CI.
# The build context must contain a prebuilt Linux agentd binary named "agentd".
# This mirrors the final stage of agentd.Dockerfile without needing a registry.
FROM scratch
COPY agentd /agentd
USER 65532:65532
ENTRYPOINT ["/agentd"]
CMD ["-config", "/etc/deos/agentd.json"]
