FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS configured
WORKDIR /opt/qiyao-browser
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY fetch.mjs render.mjs snapshot.mjs ./
RUN rm -rf /ms-playwright/chromium-1255 /ms-playwright/firefox-* /ms-playwright/webkit-* /ms-playwright/ffmpeg-* \
    && test -x /ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell

FROM scratch
COPY --from=configured / /
ENV PATH=/usr/local/bin:/usr/bin:/bin PLAYWRIGHT_BROWSERS_PATH=/ms-playwright HOME=/tmp
WORKDIR /opt/qiyao-browser
USER 65532:65532
CMD ["node", "/opt/qiyao-browser/snapshot.mjs"]
