import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const appPage = readFileSync(path.join(root, 'index.html'));
const maliciousPage = readFileSync(path.join(root, 'malicious.html'));
const port = Number(process.env.REMOTE_APP_FIXTURE_PORT ?? 4174);
const maliciousPort = Number(process.env.REMOTE_APP_MALICIOUS_PORT ?? 4175);

const headers = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy':
    "frame-ancestors http://127.0.0.1:4173 http://localhost:4173; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
};

createServer((request, response) => {
  if (request.url === '/healthz') {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
    return;
  }
  response.writeHead(200, headers);
  response.end(appPage);
}).listen(port, '127.0.0.1', () => {
  console.log(`remote app fixture listening on http://127.0.0.1:${port}/`);
});

createServer((request, response) => {
  if (request.url === '/healthz') {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
    return;
  }
  response.writeHead(200, headers);
  response.end(maliciousPage);
}).listen(maliciousPort, '127.0.0.1', () => {
  console.log(`untrusted fixture listening on http://127.0.0.1:${maliciousPort}/`);
});
