import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

export const modes = ['fixed', 'ignore-late-receipt', 'match-upload-id'];

export async function startFieldNotes(mode = 'fixed') {
  if (!modes.includes(mode)) throw new Error('Unknown fixture mode');
  const html = (await readFile(new URL('./field-notes.html', import.meta.url), 'utf8')).replace('__MODE__', mode);
  const ledger = new Map();
  const published = new Set();
  const {promise:hold, resolve:release} = Promise.withResolvers();
  const reads = [];
  const postRequests = [];
  const receiptRequests = [];
  let lost = 0;

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (status, data) => response.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'}).end(JSON.stringify(data));
    try {
      if (url.pathname === '/' && request.method === 'GET') {
        return response.writeHead(200, {'content-type':'text/html; charset=utf-8', 'cache-control':'no-store'}).end(html);
      }
      if (url.pathname === '/notes' && request.method === 'POST') {
        let raw = '';
        for await (const chunk of request) {
          raw += chunk;
          if (raw.length > 24000) return send(413, {error:'Sample too large'});
        }
        const note = JSON.parse(raw);
        postRequests.push(note.id);
        if (ledger.has(note.id)) return send(200, ledger.get(note.id));
        ledger.set(note.id, note);
        if (ledger.size === 1) {
          // Accept the note, then drop the connection mid-response. Starting
          // the response avoids stale keep-alive connection retries in browsers.
          lost += 1;
          response.writeHead(200, {'content-type':'application/json', 'content-length':'64'});
          return response.write('{', () => response.destroy());
        }
        published.add(note.id);
        return send(200, note);
      }
      if (url.pathname === '/notes' && request.method === 'GET') {
        const visible = [...published].map(key => ledger.get(key));
        reads.push(visible.map(note => note.id));
        return send(200, visible);
      }
      if (url.pathname === '/receipt' && request.method === 'GET') {
        const id = url.searchParams.get('id');
        if (!ledger.has(id)) return send(404, {error:'Unknown receipt'});
        receiptRequests.push(id);
        await hold;
        if (response.destroyed) return;
        published.add(id);
        return send(200, ledger.get(id));
      }
      return send(404, {error:'Not found'});
    } catch {
      if (!response.headersSent && !response.destroyed) send(400, {error:'Invalid sample'});
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin:'http://127.0.0.1:' + server.address().port,
    release,
    observe:() => ({ledger:[...ledger.values()], published:[...published], reads:[...reads], postRequests:[...postRequests], receiptRequests:[...receiptRequests], lost}),
    close() {
      release();
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const fixture = await startFieldNotes(process.argv[2]);
  console.log('Open ' + fixture.origin + '. Press Return to deliver the delayed receipt. Press Ctrl+C to stop.');
  const terminal = createInterface({input:process.stdin});
  terminal.on('line', fixture.release);
  terminal.on('SIGINT', () => terminal.close());
  terminal.once('close', () => fixture.close());
}
