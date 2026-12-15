import { readFileSync } from 'node:fs';
import { createServer as createHTTPServer } from 'node:http';
import { createServer as createHTTPSServer } from 'node:https';

const title = '巡星验收通讯';
const original = 'https://news.example.test/formal/scheduled-brief';
const digest = '# 巡星本地定时简报\n\n巡星验收通讯已发布。';
// Reserved for the scheduled-retry regression. Acceptance topics never start
// with this marker, so every other scheduled invocation keeps the original
// success behaviour.
const retryTopicPrefix = 'deos-scheduled-retry';
const retryDigest = '# 巡星本地定时简报\n\n重试测试已完成，原始来源已保留。';
const id = 'chatcmpl-formal-local';
const model = 'formal-fixture';
const usage = { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 };
let scheduledInvocations = 0;
let retryProviderCalls = 0;
let retryFailures = 0;
// One synthetic transient failure per distinct retry topic, so a repeated test
// run with a fresh topic exercises the retry again without a fixture restart.
const retryFailedTopics = new Set();
let videoProbes = 0;
let videoInvocations = 0;
let videoDownloads = 0;
let transcriptionRequests = 0;
const videoTasks = new Map();
const videoSource = '/minimax-local-fixture.mp4';

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function serveMinimax(request, response) {
  if (request.method === 'POST' && request.url === '/v2/video_generation') {
    if (request.headers.authorization !== 'Bearer local-formal-fixture-only') {
      response.writeHead(401).end();
      return true;
    }
    const chunks = await Array.fromAsync(request);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    const text = input.content?.find((item) => item.type === 'text')?.text;
    if (
      input.model !== 'MiniMax-H3' ||
      typeof text !== 'string' ||
      !text.trim() ||
      !Number.isInteger(input.duration) ||
      input.duration < 4 ||
      input.duration > 15 ||
      !['768P', '2K'].includes(input.resolution) ||
      !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'].includes(input.ratio)
    ) {
      json(response, 400, { error: 'invalid local video input' });
      return true;
    }
    const probe = text === 'A static blue circle on a white background.';
    if (probe) videoProbes++;
    else videoInvocations++;
    const task = {
      id: `formal-video-${videoProbes + videoInvocations}`,
      duration: input.duration,
      resolution: input.resolution,
      ratio: input.ratio === 'adaptive' ? '16:9' : input.ratio,
      queries: 0,
      probe,
    };
    videoTasks.set(task.id, task);
    json(response, 200, { task_id: task.id });
    return true;
  }

  const query = /^\/v2\/query\/video_generation\/(formal-video-\d+)$/.exec(request.url);
  if (request.method === 'GET' && query) {
    if (request.headers.authorization !== 'Bearer local-formal-fixture-only') {
      response.writeHead(401).end();
      return true;
    }
    const task = videoTasks.get(query[1]);
    if (!task) {
      response.writeHead(404).end();
      return true;
    }
    task.queries++;
    json(response, 200, {
      task: {
        id: task.id,
        model: 'MiniMax-H3',
        status: task.queries < 2 ? 'running' : 'succeeded',
        duration: task.duration,
        resolution: task.resolution,
        ratio: task.ratio,
        usage: { output_seconds: task.duration },
        content: { url: `https://cdn.hailuoai.com/formal/${task.id}.mp4` },
      },
    });
    return true;
  }

  const asset = /^\/formal\/(formal-video-\d+)\.mp4$/.exec(request.url);
  if (request.method === 'GET' && asset) {
    const task = videoTasks.get(asset[1]);
    if (!task || request.headers.authorization) {
      response.writeHead(task ? 403 : 404).end();
      return true;
    }
    const bytes = readFileSync(videoSource);
    if (!task.probe) videoDownloads++;
    response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': bytes.length });
    response.end(bytes);
    return true;
  }
  return false;
}

createHTTPServer((request, response) => {
  if (request.method === 'GET' && request.url === '/feed.xml') {
    response.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    response.end(
      `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>隔离简报来源</title><link>${original}</link><description>本地固定夹具</description><item><title>${title}</title><link>${original}</link><description>这是当前检出的固定测试内容。</description></item></channel></rss>`,
    );
    return;
  }
  if (request.method === 'GET' && request.url === '/counts') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({
        scheduledInvocations,
        retryProviderCalls,
        retryFailures,
        videoProbes,
        videoInvocations,
        videoDownloads,
        transcriptionRequests,
      }),
    );
    return;
  }
  response.writeHead(404).end();
}).listen(8080);

const chunk = (choices, counts) => ({
  id,
  object: 'chat.completion.chunk',
  created: 1,
  model,
  choices,
  ...(counts && { usage: counts }),
});

createHTTPSServer(
  { cert: readFileSync('/tls/ca.pem'), key: readFileSync('/tls/key.pem') },
  async (request, response) => {
    try {
      if (await serveMinimax(request, response)) return;
      if (request.method === 'POST' && request.url === '/v1/audio/transcriptions') {
        if (request.headers.authorization !== 'Bearer local-formal-fixture-only') {
          response.writeHead(401).end();
          return;
        }
        const chunks = await Array.fromAsync(request);
        const data = Buffer.concat(chunks);
        if (
          !request.headers['content-type']?.startsWith('multipart/form-data;') ||
          !data.includes('RIFF') ||
          !data.includes('WAVE') ||
          !data.includes('formal-asr-fixture')
        ) {
          json(response, 400, { error: 'The local transcription fixture requires a WAV.' });
          return;
        }
        transcriptionRequests++;
        json(response, 200, {
          text: '09:00 张敏：决定先核对样例合同。\n09:01 陈宇：我会在周五前提交复核记录。',
        });
        return;
      }
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== 'Bearer local-formal-fixture-only') {
      response.writeHead(401).end();
      return;
    }
    try {
      const body = await Array.fromAsync(request);
      const input = JSON.parse(Buffer.concat(body).toString());
      if (input.model !== model) {
        response.writeHead(400).end();
        return;
      }
      const userMessage = input.messages.find((message) => message.role === 'user')?.content;
      const scheduled = typeof userMessage === 'string' && userMessage.startsWith('主题：');
      const scheduledTopic = scheduled
        ? userMessage.slice('主题：'.length).split('\n', 1)[0].trim()
        : '';
      const retryScheduled = scheduled && scheduledTopic.startsWith(retryTopicPrefix);
      if (scheduled) {
        if (!userMessage.includes(title) || !userMessage.includes(original)) {
          response.writeHead(422).end();
          return;
        }
        if (retryScheduled) {
          retryProviderCalls++;
          if (!retryFailedTopics.has(scheduledTopic)) {
            if (retryFailedTopics.size >= 128) retryFailedTopics.clear();
            retryFailedTopics.add(scheduledTopic);
            retryFailures++;
            json(response, 503, {
              error: { code: 'model_unavailable', message: 'synthetic transient provider failure' },
            });
            return;
          }
        }
        scheduledInvocations++;
      }
      let content = 'fixture route ready';
      if (scheduled) {
        content = retryScheduled ? retryDigest : digest;
      } else if (
        typeof userMessage === 'string' &&
        /^Current user question:\n查看我的计划与运行 [a-f0-9]{8}$/.test(userMessage)
      ) {
        content =
          input.messages.at(-1)?.content === userMessage
            ? JSON.stringify({ action: 'list_plans_and_runs' })
            : JSON.stringify({ action: 'final', content: '请查看本次查询结果。' });
      }
      if (input.stream) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const frames = [
          chunk([{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }]),
          chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]),
          chunk([], usage),
        ];
        response.end(
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
        );
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          id,
          object: 'chat.completion',
          created: 1,
          model,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage,
        }),
      );
    } catch {
      response.writeHead(400).end();
    }
  },
).listen(8443);
