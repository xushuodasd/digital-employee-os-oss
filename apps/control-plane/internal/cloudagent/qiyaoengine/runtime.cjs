const { createInterface } = require('node:readline');

const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = reader[Symbol.asyncIterator]();
const signal = new AbortController().signal;
let sequence = 0;

async function receive() {
  const { value, done } = await lines.next();
  if (done) throw Error('host disconnected');
  return JSON.parse(value);
}

function send(message) {
  return new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(message) + '\n', (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function request(method, details) {
  const id = ++sequence;
  await send({ method, id, ...details });
  const response = await receive();
  if (response.id !== id) throw Error('mismatched host response');
  if (response.retry) {
    throw Object.assign(Error('模型连接暂时中断。'), { code: 'service_unavailable' });
  }
  return response.result;
}

async function run() {
  try {
    const init = await receive();
    let modelCalls = 0;
    const askModel = (messages, tools, key) => {
      modelCalls++;
      return request('model', { messages, tools, key });
    };
    const tools = init.tools.map(({ name, description, fields, optional, allowEmpty, mutation }) => {
      const dispatch = (args) => request('tool', { name, args });
      const tool = QyPi.tool(name, description, fields, dispatch, optional);
      if (allowEmpty) {
        for (const field of Object.values(tool.parameters.properties)) delete field.minLength;
      }
      return {
        ...tool,
        mutation,
        async execute(_id, args, signal) {
          signal.throwIfAborted();
          const result = await dispatch(args);
          const text = typeof result === 'string' ? result : JSON.stringify(result);
          return { content: [{ type: 'text', text }], details: {} };
        },
      };
    });
    const result = await QyPi.run({
      messages: init.messages,
      model: init.model,
      limits: init.limits,
      tools,
      signal,
      maxTurns: init.maxModelCalls,
      // Activate Pi's in-run mutation receipts. An interrupted worker lease is
      // terminal, so these receipts are not advertised as restart recovery.
      onCheckpoint: () => {},
      ask: async (messages, declarations, _chunk, _summary, key) => {
        let reply = await askModel(messages, declarations, key);
        if (!init.lengthRecovery || !declarations.length || reply.finish !== 'length') return reply;

        // Resume from the last complete history. No truncated text or tool arguments enter Pi.
        const recovery = { role: 'system', content: init.lengthRecovery };
        const batch = [...messages];
        if (batch[0]?.role === 'system') {
          batch[0] = { ...batch[0], content: batch[0].content + '\n\n' + recovery.content };
        } else {
          batch.unshift(recovery);
        }
        for (
          let attempt = 1;
          reply.finish === 'length' && modelCalls < init.maxModelCalls;
          attempt++
        ) {
          reply = await askModel(batch, declarations, `${key}-length-${attempt}`);
        }
        return reply.finish === 'length' ? { model: reply.model, finish: reply.finish } : reply;
      },
    });
    await send({ method: 'done', result });
  } catch (error) {
    await send({
      method: 'failed',
      code: error?.code === 'pi_progress_saved' ? 'limit' : 'execution',
    });
  } finally {
    reader.close();
    process.stdin.pause();
  }
}

void run();
