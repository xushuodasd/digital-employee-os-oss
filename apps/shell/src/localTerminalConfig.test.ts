// @vitest-environment node

import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import configureVite from '../vite.config';

const terminalProxyPath = '^/__deos_terminal/';
const origin = 'http://127.0.0.1:5173';
const credential = `deos:${'0'.repeat(32)}`;

function request(headers: IncomingHttpHeaders = {}, url = '/__deos_terminal/ws') {
  const socket = new Socket();
  Object.defineProperty(socket, 'localPort', { value: 5173 });
  const incoming = new IncomingMessage(socket);
  incoming.method = 'GET';
  incoming.url = url;
  incoming.headers = { host: '127.0.0.1:5173', ...headers };
  return incoming;
}

function terminalProxy() {
  const proxy = configureVite({ command: 'serve', mode: 'development' }).server?.proxy?.[
    terminalProxyPath
  ];
  if (typeof proxy === 'string' || !proxy?.bypass) throw new Error('Missing local terminal guard');
  return { proxy, bypass: proxy.bypass };
}

beforeEach(() => vi.stubEnv('DEOS_LOCAL_TERMINAL_AUTH', credential));
afterEach(() => vi.unstubAllEnvs());

test('production builds, preview servers and default dev servers omit the terminal', () => {
  const expectDisabled = (config: ReturnType<typeof configureVite>) => {
    expect(config.define?.['import.meta.env.DEOS_LOCAL_TERMINAL_PATH']).toBe('""');
    expect(config.server?.proxy).not.toHaveProperty(terminalProxyPath);
    expect(config.preview?.proxy).not.toHaveProperty(terminalProxyPath);
  };

  expectDisabled(configureVite({ command: 'build', mode: 'production' }));
  expectDisabled(configureVite({ command: 'serve', mode: 'production', isPreview: true }));
  vi.stubEnv('DEOS_LOCAL_TERMINAL_AUTH', undefined);
  expectDisabled(configureVite({ command: 'serve', mode: 'development' }));
});

test('the terminal proxy forwards only same-origin requests and replaces browser credentials', () => {
  const { proxy, bypass } = terminalProxy();
  expect(proxy.target).toBe('http://127.0.0.1:15176');
  const crossSite = request({ origin: 'https://example.invalid', 'sec-fetch-site': 'cross-site' });
  const direct = request();
  const browser = request({
    'sec-fetch-site': 'same-origin',
    cookie: 'browser=session',
    authorization: 'Bearer browser',
    'proxy-authorization': 'Basic browser',
  });

  expect(bypass(crossSite, new ServerResponse(crossSite), proxy)).toBe(false);
  expect(bypass(direct, new ServerResponse(direct), proxy)).toBe(false);
  expect(bypass(browser, new ServerResponse(browser), proxy)).toBeUndefined();
  expect(browser.headers.authorization).toBe(`Basic ${Buffer.from(credential).toString('base64')}`);
  expect(browser.headers.cookie).toBeUndefined();
  expect(browser.headers['proxy-authorization']).toBeUndefined();

  expect(bypass(crossSite, undefined, proxy)).toBe(false);
  expect(bypass(direct, undefined, proxy)).toBe(false);
  expect(bypass(request({ origin, host: 'example.invalid' }), undefined, proxy)).toBe(false);
  expect(bypass(request({ origin }, '/__deos_terminal/ws?arg=other'), undefined, proxy)).toBe(
    false,
  );
  expect(bypass(request({ origin }), undefined, proxy)).toBeUndefined();
});
