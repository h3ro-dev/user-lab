import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const samples = {
  stone:{label:'Stone sample', transcript:'A stone arch', tone:340},
  linen:{label:'Linen sample', transcript:'A folded linen panel', tone:520},
};
const modes = ['fixed', 'retain-used-clip', 'clear-retyped-words', 'clear-new-clip', 'apply-stale-transcript'];

function wave(tone) {
  const rate = 8000, count = rate;
  const bytes = Buffer.alloc(44 + count);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + count, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate, 28);
  bytes.writeUInt16LE(1, 32); bytes.writeUInt16LE(8, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(count, 40);
  for (let n = 0; n < count; n++) bytes[44 + n] = 128 + Math.round(40 * Math.sin(n * 2 * Math.PI * tone / rate));
  return bytes;
}

export async function startCaptions(mode = 'fixed') {
  if (!modes.includes(mode)) throw Error('Unknown fixture mode');
  const html = (await readFile(new URL('./captions.html', import.meta.url), 'utf8')).replace('__MODE__', mode);
  const uploads = new Map(), saved = new Map(), bound = new Set();
  const posts = [], receipts = [], transcripts = [];
  const loss = Promise.withResolvers(), receipt = Promise.withResolvers(), transcript = Promise.withResolvers();

  const server = createServer(async (req, res) => {
    const json = (status, body) => res.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'}).end(JSON.stringify(body));
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        return res.writeHead(200, {'content-type':'text/html; charset=utf-8'}).end(html);
      }
      if (req.method === 'POST' && url.pathname === '/uploads') {
        const sample = url.searchParams.get('sample');
        if (!Object.hasOwn(samples, sample)) return json(404, {error:'Unknown sample'});
        const id = randomUUID();
        uploads.set(id, {id, sample});
        return json(201, {id, label:samples[sample].label});
      }
      const id = url.searchParams.get('id'), clip = uploads.get(id);
      if (req.method === 'GET' && url.pathname === '/audio' && clip) {
        const audio = wave(samples[clip.sample].tone);
        return res.writeHead(200, {'content-type':'audio/wav', 'content-length':audio.length}).end(audio);
      }
      if (req.method === 'GET' && url.pathname === '/transcript' && clip) {
        transcripts.push(id);
        if (clip.sample === 'stone') await transcript.promise;
        if (!res.destroyed) return json(200, {id, text:samples[clip.sample].transcript});
        return;
      }
      if (req.method === 'POST' && url.pathname === '/captions') {
        let body = '';
        for await (const part of req) {
          body += part;
          if (body.length > 4096) return json(413, {error:'Caption too long'});
        }
        const entry = JSON.parse(body);
        const record = {entry, status:0};
        posts.push(record);
        if (saved.has(entry.id)) return json(record.status = 200, saved.get(entry.id));
        if (entry.uploadId && bound.has(entry.uploadId)) return json(record.status = 409, {error:'Recording already used'});
        if (entry.uploadId && !uploads.has(entry.uploadId)) return json(record.status = 400, {error:'Unknown recording'});
        saved.set(entry.id, entry);
        if (entry.uploadId) bound.add(entry.uploadId);
        if (saved.size === 1) {
          await loss.promise;
          if (res.destroyed) return;
          record.status = 'response-lost';
          res.writeHead(200, {'content-type':'application/json', 'content-length':'64'});
          return res.write('{', () => res.destroy());
        }
        return json(record.status = 200, entry);
      }
      if (req.method === 'GET' && url.pathname === '/receipt' && saved.has(id)) {
        receipts.push(id);
        await receipt.promise;
        if (!res.destroyed) return json(200, saved.get(id));
        return;
      }
      return json(404, {error:'Unknown request'});
    } catch {
      if (!res.headersSent && !res.destroyed) return json(400, {error:'Invalid caption'});
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin:'http://127.0.0.1:' + server.address().port,
    lose:loss.resolve, deliver:receipt.resolve, finishTranscript:transcript.resolve,
    observe:() => structuredClone({uploads:[...uploads.values()], saved:[...saved.values()], bound:[...bound], posts, receipts, transcripts}),
    close() {
      loss.resolve(); receipt.resolve(); transcript.resolve();
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      return closed;
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const fixture = await startCaptions(process.argv[2]);
  console.log('Open ' + fixture.origin + '. Type loss, receipt, or transcript and press Return. Ctrl+C stops the fixture.');
  const terminal = createInterface({input:process.stdin});
  const commands = new Map([['loss',fixture.lose], ['receipt',fixture.deliver], ['transcript',fixture.finishTranscript]]);
  terminal.on('line', line => commands.get(line.trim())?.());
  terminal.on('SIGINT', () => terminal.close());
  terminal.once('close', () => fixture.close());
}
