import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

export async function startDesk({outcome = 'success', mode = 'fixed'} = {}) {
  if (!['success','reject-parent','reject-child'].includes(outcome)) throw Error('Unknown outcome');
  if (!['fixed','announce-early','reuse-key'].includes(mode)) throw Error('Unknown mode');
  const cases = {success:'Demo · Accept both', 'reject-parent':'Demo · Decline first', 'reject-child':'Demo · Decline second'};
  const html = (await readFile(new URL('./desk.html', import.meta.url), 'utf8'))
    .replace('__MODE__', mode).replace('__CASE__', cases[outcome]);
  const parent = Promise.withResolvers(), child = Promise.withResolvers();
  const requests = [], accepted = new Map(), usedKeys = new Set();
  const server = createServer(async (req, res) => {
    const json = (status, body) => res.writeHead(status, {'content-type':'application/json', 'cache-control':'no-store'}).end(JSON.stringify(body));
    try {
      if (req.url === '/' && req.method === 'GET') {
        return res.writeHead(200, {'content-type':'text/html; charset=utf-8'}).end(html);
      }
      if (req.url === '/requests' && req.method === 'GET') return json(200, [...accepted.values()]);
      if (req.url !== '/requests' || req.method !== 'POST') return json(404, {error:'Unknown path'});
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 12288) return json(413, {error:'Request too large'});
      }
      const entry = JSON.parse(body);
      const record = {entry, status:null};
      const index = requests.push(record);
      function reply(status, value) {
        record.status = status;
        // The desk still finishes a decision if a reload closed the socket.
        if (!res.destroyed) return json(status, value);
      }
      if (usedKeys.has(entry.id)) return reply(409, {error:'This submission key has already been used.'});
      usedKeys.add(entry.id);
      if (entry.parentId && !accepted.has(entry.parentId)) return reply(409, {error:'The first request has not been accepted.'});
      if (index === 1) await parent.promise;
      if (index === 2 && outcome !== 'reject-parent') await child.promise;
      if ((index === 1 && outcome === 'reject-parent') || (index === 2 && outcome === 'reject-child')) {
        return reply(422, {error:'The equipment desk declined this request.'});
      }
      accepted.set(entry.id, entry);
      return reply(201, entry);
    } catch {
      if (!res.destroyed && !res.headersSent) json(400, {error:'Invalid request'});
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin:'http://127.0.0.1:' + server.address().port,
    releaseParent:parent.resolve, releaseChild:child.resolve,
    observe:() => structuredClone({requests, accepted:[...accepted.values()]}),
    close() {
      parent.resolve(); child.resolve();
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const desk = await startDesk({outcome:process.argv[2], mode:process.argv[3]});
  console.log('Open ' + desk.origin + '. Enter parent or child to resolve that request. Ctrl+C stops the demo.');
  const terminal = createInterface({input:process.stdin});
  const commands = new Map([['parent',desk.releaseParent], ['child',desk.releaseChild]]);
  terminal.on('line', line => {
    const command = line.trim();
    if (!commands.has(command)) return console.log('Enter parent or child.');
    commands.get(command)();
    console.log(command === 'parent' ? 'First reply released.' : 'Second reply released.');
  });
  terminal.on('SIGINT', () => terminal.close());
  terminal.once('close', () => desk.close());
}
