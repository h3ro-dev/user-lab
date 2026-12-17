import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const tracks = [{id:'low',name:'Low tone',hz:220}, {id:'high',name:'High tone',hz:660}];

function wav(hz) {
  const rate = 8000, length = rate * 6;
  const data = Buffer.alloc(44 + length);
  data.write('RIFF', 0); data.writeUInt32LE(36 + length, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate, 28);
  data.writeUInt16LE(1, 32); data.writeUInt16LE(8, 34);
  data.write('data', 36); data.writeUInt32LE(length, 40);
  for (let i = 0; i < length; i++) data[44 + i] = 128 + Math.round(37 * Math.sin(i * 2 * Math.PI * hz / rate));
  return data;
}

export async function startDesk({scenario = 'late-playback', mode = 'fixed'} = {}) {
  if (!['late-playback','late-list','retry-playback','late-save'].includes(scenario)) throw Error('Unknown scenario');
  if (!['fixed','play-stale','reset-on-list','save-on-retry','queue-on-retry','clear-next'].includes(mode)) throw Error('Unknown mode');
  const html = (await readFile(new URL('./desk.html', import.meta.url), 'utf8'))
    .replace('__MODE__', mode).replace('__SCENARIO__', scenario);
  const clips = new Map(tracks.map(track => [track.id,wav(track.hz)]));
  const playback = Promise.withResolvers(), refresh = Promise.withResolvers(), save = Promise.withResolvers();
  const reads = [], postRequests = [], notes = [], saveReplies = [];
  let listReads = 0;
  const server = createServer(async (req,res) => {
    const json = (status, body) => res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(body));
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/demo/release') {
        const held = {'late-playback':playback, 'late-list':refresh, 'late-save':save}[scenario];
        if (!held) return json(409, {error:'This exercise has no delayed reply'});
        held.resolve();
        return json(200, {released:scenario});
      }
      if (req.method === 'GET' && url.pathname === '/') {
        return res.writeHead(200, {'content-type':'text/html; charset=utf-8'}).end(html);
      }
      if (req.method === 'GET' && url.pathname === '/tracks') {
        const initial = ++listReads === 1;
        if (!initial && scenario === 'late-list') await refresh.promise;
        if (!res.destroyed) return json(200, initial ? tracks : tracks.toReversed());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/audio') {
        const id = url.searchParams.get('id');
        const bytes = clips.get(id);
        if (!bytes) return json(404, {error:'Recording not found'});
        const firstRead = !reads.some(read => read.id === id);
        const read = {id, status:null};
        reads.push(read);
        if (id === 'low' && firstRead) {
          if (scenario === 'retry-playback') { read.status = 503; return json(503, {error:'Playback temporarily unavailable'}); }
          if (scenario === 'late-playback') await playback.promise;
        }
        if (res.destroyed) return;
        read.status = 200;
        return res.writeHead(200, {'content-type':'audio/wav','content-length':bytes.length,'cache-control':'no-store'}).end(bytes);
      }
      if (req.method === 'POST' && url.pathname === '/notes') {
        const attempt = postRequests.push(null) - 1;
        let body = '';
        for await (const part of req) {
          body += part;
          if (body.length > 4096) return json(413, {error:'Note too long'});
        }
        const note = JSON.parse(body);
        postRequests[attempt] = note;
        if (!clips.has(note.recordingId) || !note.text.trim()) return json(400, {error:'Choose a recording and add a note'});
        if (notes.some(entry => entry.id === note.id)) return json(409, {error:'Submission key already used'});
        notes.push(note);
        if (scenario === 'late-save' && notes.length === 1) await save.promise;
        if (res.destroyed) return;
        saveReplies.push(note.id);
        return json(201, note);
      }
      return json(404, {error:'Not found'});
    } catch {
      if (!res.headersSent && !res.destroyed) return json(400, {error:'Invalid request'});
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin:'http://127.0.0.1:' + server.address().port,
    releasePlayback:playback.resolve, releaseList:refresh.resolve, releaseSave:save.resolve,
    digest:id => createHash('sha256').update(clips.get(id)).digest('hex'),
    observe:() => structuredClone({reads,listReads,postRequests,notes,saveReplies}),
    close() {
      playback.resolve(); refresh.resolve(); save.resolve();
      server.closeAllConnections();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const desk = await startDesk({scenario:process.argv[2], mode:process.argv[3]});
  console.log('Open ' + desk.origin + ' for ' + (process.argv[2] ?? 'late-playback') + '. Ctrl+C ends the demo.');
  if (process.argv[2] !== 'retry-playback') console.log('Use Release reply on the page or type playback, list, or save here.');
  const commands = new Map([['playback',desk.releasePlayback],['list',desk.releaseList],['save',desk.releaseSave]]);
  const terminal = createInterface({input:process.stdin});
  terminal.on('line', line => commands.get(line.trim())?.());
  terminal.on('SIGINT', () => terminal.close());
  terminal.once('close', () => desk.close());
}
