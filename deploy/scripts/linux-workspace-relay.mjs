import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { validateHeaderName, validateHeaderValue } from 'node:http';
import { createServer } from 'node:net';

const credential = process.env.DEOS_LOCAL_TERMINAL_AUTH ?? '';
if (!/^deos:[a-zA-Z0-9]{32,128}$/.test(credential)) {
  process.stderr.write('Set DEOS_LOCAL_TERMINAL_AUTH to a dedicated local preview credential.\n');
  process.exit(1);
}
delete process.env.DEOS_LOCAL_TERMINAL_AUTH;

const expectedAuthorization = Buffer.from(`Basic ${Buffer.from(credential).toString('base64')}`);
const maximumHeaderBytes = 8192;
const terminalPath = '/__deos_terminal';
const forwardedHeaders = [
  'host',
  'origin',
  'upgrade',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-protocol',
  'sec-websocket-extensions',
];
const connections = new Set();

const server = createServer((socket) => {
  connections.add(socket);
  socket.on('error', () => socket.destroy());
  const timeout = setTimeout(() => socket.destroy(), 5000);
  socket.on('close', () => {
    clearTimeout(timeout);
    connections.delete(socket);
  });

  let buffer = Buffer.alloc(0);
  socket.on('data', readHandshake);

  function readHandshake(chunk) {
    if (buffer.length + chunk.length > maximumHeaderBytes) {
      socket.removeListener('data', readHandshake);
      socket.pause();
      return reject(socket, '431 Request Header Fields Too Large');
    }
    buffer = Buffer.concat([buffer, chunk]);
    const end = buffer.indexOf('\r\n\r\n');
    if (end < 0) return;

    clearTimeout(timeout);
    socket.removeListener('data', readHandshake);
    socket.pause();
    if (end + 4 !== buffer.length) return reject(socket, '400 Bad Request');
    const [requestLine, ...lines] = buffer.toString('latin1', 0, end).split('\r\n');
    const headers = new Map();
    for (const line of lines) {
      const separator = line.indexOf(':');
      const name = line.slice(0, separator).toLowerCase();
      const value = line.slice(separator + 1);
      if (separator < 1 || headers.has(name)) {
        return reject(socket, '400 Bad Request');
      }
      try {
        validateHeaderName(name);
        validateHeaderValue(name, value);
      } catch {
        return reject(socket, '400 Bad Request');
      }
      headers.set(name, value.trim());
    }
    if (
      !headers.get('host') ||
      headers.has('transfer-encoding') ||
      (headers.has('content-length') && headers.get('content-length') !== '0')
    ) {
      return reject(socket, '400 Bad Request');
    }

    const authorization = Buffer.from(headers.get('authorization') ?? '');
    if (
      authorization.length !== expectedAuthorization.length ||
      !timingSafeEqual(authorization, expectedAuthorization)
    ) {
      return reject(socket, '401 Unauthorized');
    }

    const upgrade = requestLine === `GET ${terminalPath}/ws HTTP/1.1`;
    const http = [`GET ${terminalPath}/ HTTP/1.1`, `GET ${terminalPath}/token HTTP/1.1`].includes(
      requestLine,
    );
    if (upgrade) {
      if (
        headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
        !headers
          .get('connection')
          ?.toLowerCase()
          .split(',')
          .some((value) => value.trim() === 'upgrade') ||
        headers.get('sec-websocket-protocol') !== 'tty' ||
        !headers.get('origin') ||
        !headers.get('sec-websocket-key') ||
        headers.get('sec-websocket-version') !== '13'
      ) {
        return reject(socket, '400 Bad Request');
      }
    } else if (!http || headers.has('upgrade')) {
      return reject(socket, '404 Not Found');
    }

    // Forward only terminal protocol headers. Authentication ends at this relay.
    const request =
      [
        requestLine,
        `connection: ${upgrade ? 'Upgrade' : 'close'}`,
        ...forwardedHeaders
          .filter((name) => headers.has(name))
          .map((name) => `${name}: ${headers.get(name)}`),
      ].join('\r\n') + '\r\n\r\n';
    openTerminalRelay(socket, request, upgrade);
  }
});

function reject(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroySoon();
}

function openTerminalRelay(socket, request, upgrade) {
  const relay = spawn(
    'docker',
    ['exec', '-i', 'deos-linux-terminal-preview', 'socat', 'STDIO', 'TCP:127.0.0.1:7681'],
    { windowsHide: true },
  );
  relay.stdout.pipe(socket);
  relay.stderr.resume();
  relay.stdin.on('error', () => socket.destroy());
  relay.on('error', () => socket.destroy());
  relay.on('close', () => socket.end());
  socket.on('close', () => {
    relay.stdin.destroy();
    relay.kill();
  });

  relay.stdin.write(request, 'latin1');
  if (upgrade) socket.pipe(relay.stdin);
}

server.maxConnections = 12;
server.on('error', (error) => {
  process.exitCode = 1;
  process.stderr.write(`Unable to start the Linux workspace relay (${error.code}).\n`);
});
server.listen(15176, '127.0.0.1', () => {
  process.stdout.write('Linux workspace relay listening on 127.0.0.1:15176\n');
});

function shutdown() {
  server.close();
  for (const socket of connections) socket.destroy();
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
