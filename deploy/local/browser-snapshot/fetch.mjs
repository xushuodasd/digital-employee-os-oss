import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';

const maxPageBytes = 256 * 1024;
const timeoutMs = 6500;

// The target and its peer come from the allowlisted workload specification.
// No redirects, proxy, cookies, resolver, or model-supplied headers are used.
export async function fetchApprovedHtml(rawURL, peer) {
  const url = new URL(rawURL);
  if (
    !isIPv4(peer) ||
    (isIPv4(url.hostname) && url.hostname !== peer) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.href !== rawURL
  ) {
    throw new Error('invalid browser destination');
  }
  const transport = url.protocol === 'https:' ? https : http;
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: 'GET',
        agent: false,
        family: 4,
        signal,
        headers: {
          Accept: 'text/html',
          'Accept-Encoding': 'identity',
          'User-Agent': 'QiyaoBrowserSnapshot/1.0',
        },
        lookup(hostname, options, callback) {
          if (hostname !== url.hostname) {
            callback(new Error('unapproved hostname'));
            return;
          }
          if (options.all) callback(null, [{ address: peer, family: 4 }]);
          else callback(null, peer, 4);
        },
      },
      (response) => {
        response.once('error', reject);
        const [media, ...parameters] = (response.headers['content-type'] ?? '')
          .toLowerCase()
          .split(';');
        const expectedPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
        const encoding = response.headers['content-encoding'];
        if (
          response.socket?.remoteAddress !== peer ||
          response.socket?.remotePort !== expectedPort ||
          response.statusCode !== 200 ||
          media.trim() !== 'text/html' ||
          (encoding && encoding !== 'identity') ||
          parameters.some(
            (parameter) =>
              /^\s*charset\s*=/u.test(parameter) &&
              !/^\s*charset\s*=\s*"?utf-8"?\s*$/u.test(parameter),
          ) ||
          Number(response.headers['content-length']) > maxPageBytes
        ) {
          reject(new Error('unapproved page response'));
          response.destroy();
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxPageBytes) {
            reject(new Error('page exceeds the browser input limit'));
            response.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.once('end', () => {
          try {
            resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.once('error', reject);
    request.end();
  });
}
