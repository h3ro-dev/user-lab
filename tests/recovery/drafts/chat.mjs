import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const page = readFileSync(new URL('chat.html', import.meta.url), 'utf8');
const devices = ['desk', 'other'];

export const modes = {
  correct: 'Match the receipt to its send and keep newer edits.',
  'clear-on-receipt': 'Clear the current draft whenever an own receipt arrives.',
  'match-message-text': 'Treat the same words from another device as confirmation.',
};

export async function startChat(mode = 'correct') {
  if (!Object.hasOwn(modes, mode)) throw Error('Unknown chat demo mode ' + mode);

  const history = new Map();
  const streams = new Set();
  let waiting;
  let received = 0;
  const json = (response, status, data) => {
    response.writeHead(status, {'content-type': 'application/json', 'cache-control': 'no-store'});
    response.end(JSON.stringify(data));
  };
  const broadcast = entry => {
    for (const stream of streams) {
      // The sender receives its own receipt through the POST response.
      if (stream.device !== entry.device) stream.response.write('data: ' + JSON.stringify(entry) + '\n\n');
    }
  };

  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET' && path.pathname === '/') {
      response.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
      response.end(page);
      return;
    }
    if (request.method === 'GET' && path.pathname === '/chat') {
      json(response, 200, {mode, history: [...history.values()]});
      return;
    }
    if (request.method === 'GET' && path.pathname === '/updates') {
      const device = path.searchParams.get('device');
      if (!devices.includes(device)) return json(response, 400, {});
      const stream = {device, response};
      streams.add(stream);
      response.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache'});
      response.write(': connected\n\n');
      response.once('close', () => streams.delete(stream));
      return;
    }
    if (request.method === 'POST' && path.pathname === '/messages') {
      try {
        const bytes = [];
        let total = 0;
        for await (const chunk of request) {
          total += chunk.length;
          if (total > 32_768) return json(response, 413, {});
          bytes.push(chunk);
        }
        const {device, id, text, attachment} = JSON.parse(Buffer.concat(bytes).toString('utf8'));
        if (!devices.includes(device) || typeof id !== 'string' || !id.startsWith(device + '-') ||
            typeof text !== 'string' || !text.trim() || text.length > 800) {
          return json(response, 400, {});
        }
        if (attachment !== null && (typeof attachment?.name !== 'string' ||
            typeof attachment?.base64 !== 'string' || attachment.base64.length > 5_464)) {
          return json(response, 400, {});
        }
        const existing = history.get(id);
        if (existing) return json(response, 200, existing);
        const entry = {id, device, text, attachment};
        history.set(id, entry);
        received++;
        if (device === 'desk' && received === 1) {
          // The first message is already in history. Keep only its response pending.
          waiting = {response, entry};
        } else {
          json(response, 200, entry);
          broadcast(entry);
        }
      } catch {
        json(response, 400, {});
      }
      return;
    }
    json(response, 404, {});
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    base: 'http://127.0.0.1:' + server.address().port,
    observe: () => structuredClone({
      received, holding: Boolean(waiting), history: [...history.values()],
      listening: [...streams].map(stream => stream.device).sort(),
    }),
    releaseReceipt() {
      if (!waiting) throw Error('No receipt is held');
      const {response, entry} = waiting;
      waiting = undefined;
      json(response, 200, entry);
      broadcast(entry);
    },
    async close() {
      for (const stream of streams) stream.response.end();
      waiting?.response.end();
      const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] ?? 'correct';
  const chat = await startChat(mode);
  console.log(modes[mode]);
  console.log('Open the chat at ' + chat.base);
  console.log('Open the other device in another window at ' + chat.base + '/?device=other');
  console.log('Press Return here after the first send to deliver the held receipt.');
  const terminal = createInterface({input: process.stdin, output: process.stdout});
  terminal.on('line', () => {
    if (chat.observe().holding) chat.releaseReceipt();
    else console.log('Send the first message from the main chat window.');
  });
  terminal.once('close', () => chat.close());
}
