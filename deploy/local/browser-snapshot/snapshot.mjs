import http from 'node:http';
import { fetchApprovedHtml } from './fetch.mjs';
import { renderPage } from './render.mjs';

const destination = process.env.QY_BROWSER_URL;
const peer = process.env.QY_BROWSER_IP;
if (!destination || !peer) throw new Error('missing browser destination');
process.env.HOME = '/tmp';

let captureStarted = false;
let result;
let failed = false;
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' || req.url !== '/snapshot') {
    res.writeHead(404).end();
    return;
  }
  if (!captureStarted) {
    captureStarted = true;
    fetchApprovedHtml(destination, peer)
      .then(renderPage)
      .then(
        ({ title, text }) => {
          result = JSON.stringify({ url: destination, title, text });
        },
        () => {
          failed = true;
        },
      );
  }
  if (result) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(result);
  } else {
    res.writeHead(failed ? 424 : 202).end();
  }
});
server.listen(8199, '0.0.0.0');
// Even if an unreachable control plane cannot delete its workload, the
// browser process and its disposable profile must not stay alive.
setTimeout(() => process.exit(0), 24_000).unref();
