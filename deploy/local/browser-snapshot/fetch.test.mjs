import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { fetchApprovedHtml } from './fetch.mjs';

test('a pinned GET reads HTML and never follows redirects, proxies or larger responses', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({
      method: req.method,
      path: req.url,
      auth: req.headers.authorization,
      cookies: req.headers.cookie,
    });
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/must-not-fetch' }).end();
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(req.url === '/oversized' ? 'a'.repeat(256 * 1024 + 1) : '<p>Verified fixture</p>');
  });
  t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://fixture.example.test:${server.address().port}`;
  assert.equal(
    await fetchApprovedHtml(`${endpoint}/report`, '127.0.0.1'),
    '<p>Verified fixture</p>',
  );
  await assert.rejects(fetchApprovedHtml(`${endpoint}/redirect`, '127.0.0.1'));
  await assert.rejects(fetchApprovedHtml(`${endpoint}/oversized`, '127.0.0.1'));
  assert.deepEqual(
    requests,
    ['/report', '/redirect', '/oversized'].map((path) => ({
      method: 'GET',
      path,
      auth: undefined,
      cookies: undefined,
    })),
  );
});
