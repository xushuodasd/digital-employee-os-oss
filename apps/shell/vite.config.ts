import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin, type ProxyOptions } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function readBuildInfo() {
  let version = '0.0.0';
  try {
    const rootPackage = JSON.parse(
      readFileSync(path.resolve(rootDir, '../../package.json'), 'utf8'),
    ) as { version?: unknown };
    if (typeof rootPackage.version === 'string' && rootPackage.version) {
      version = rootPackage.version;
    }
  } catch {
    // Fall back to the default version when the root manifest is unavailable.
  }
  let commit = 'unknown';
  try {
    commit =
      execSync('git rev-parse --short HEAD', {
        cwd: rootDir,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim() || 'unknown';
  } catch {
    // Source archives may not include git metadata.
  }
  return { version, commit, time: new Date().toISOString() };
}

const buildInfo = readBuildInfo();
const apiTarget = process.env.DEOS_API_TARGET ?? 'http://127.0.0.1:8081';
// Keep the browser's Host so the control plane can validate same-origin account requests.
const proxy = { '/v1': { target: apiTarget, xfwd: true, ws: true } };

const terminalPath = '/__deos_terminal/';
const terminalTarget = 'http://127.0.0.1:15176';

const terminalLoopbackOnly: Plugin = {
  name: 'deos-local-terminal-loopback',
  configureServer(server) {
    // Vite applies CLI arguments before the server resolves its host.
    if (server.config.server.host !== '127.0.0.1') {
      throw new Error('The local terminal requires the Vite host to be 127.0.0.1');
    }
  },
};

function terminalProxy(credential: string): ProxyOptions {
  const authorization = `Basic ${Buffer.from(credential, 'utf8').toString('base64')}`;
  return {
    target: terminalTarget,
    ws: true,
    bypass(request, response) {
      const host = `127.0.0.1:${request.socket.localPort}`;
      const origin = `http://${host}`;
      const fetchSite = request.headers['sec-fetch-site'];
      const suppliedOrigin = request.headers.origin;
      const isSameOrigin = suppliedOrigin === origin;
      const referer = request.headers.referer;
      if (
        request.method !== 'GET' ||
        request.headers.host !== host ||
        !request.url?.startsWith(terminalPath) ||
        request.url.includes('?') ||
        (suppliedOrigin !== undefined && !isSameOrigin) ||
        (fetchSite !== undefined && fetchSite !== 'same-origin') ||
        (response
          ? !(isSameOrigin || fetchSite === 'same-origin' || referer?.startsWith(origin + '/'))
          : !isSameOrigin)
      ) {
        return false;
      }

      // Vite's bypass runs before it makes either type of upstream request.
      delete request.headers.cookie;
      delete request.headers['proxy-authorization'];
      request.headers.authorization = authorization;
    },
    configure(upstream) {
      upstream.on('proxyRes', (response) => {
        delete response.headers['set-cookie'];
        response.headers['cache-control'] = 'no-store';
        response.headers['content-security-policy'] = "frame-ancestors 'self'";
        response.headers['cross-origin-resource-policy'] = 'same-origin';
      });
    },
  };
}

export default defineConfig(({ command, isPreview }) => {
  const credential =
    command === 'serve' && !isPreview ? process.env.DEOS_LOCAL_TERMINAL_AUTH : undefined;
  if (credential && !/^deos:[A-Za-z0-9]{32,128}$/.test(credential)) {
    throw new Error(
      'DEOS_LOCAL_TERMINAL_AUTH requires a deos account and a random local credential',
    );
  }

  return {
    plugins: credential ? [react(), terminalLoopbackOnly] : [react()],
    define: {
      'import.meta.env.DEOS_LOCAL_TERMINAL_PATH': JSON.stringify(credential ? terminalPath : ''),
      __DEOS_APP_VERSION__: JSON.stringify(buildInfo.version),
      __DEOS_BUILD_COMMIT__: JSON.stringify(buildInfo.commit),
      __DEOS_BUILD_TIME__: JSON.stringify(buildInfo.time),
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, 'src'),
        '@deos/ui': path.resolve(rootDir, '../../packages/ui/src/index.tsx'),
      },
    },
    server: {
      host: credential ? '127.0.0.1' : undefined,
      port: 5173,
      proxy: credential ? { ...proxy, ['^' + terminalPath]: terminalProxy(credential) } : proxy,
    },
    preview: {
      port: 4173,
      proxy,
    },
  };
});
