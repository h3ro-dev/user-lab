import {createServer} from 'node:http';
import {createReadStream, readFileSync, realpathSync, statSync} from 'node:fs';
import {extname, join, resolve, sep} from 'node:path';
import {once} from 'node:events';

const types = {
  '.html': 'text/html; charset=utf-8', '.css':'text/css', '.js':'text/javascript',
  '.mjs':'text/javascript', '.json':'application/json', '.svg':'image/svg+xml',
  '.wasm':'application/wasm', '.webmanifest':'application/manifest+json',
  '.webp':'image/webp', '.avif':'image/avif', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.png':'image/png', '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf',
  '.md':'text/plain; charset=utf-8', '.patch':'text/plain; charset=utf-8', '.xml':'application/xml', '.csv':'text/csv; charset=utf-8', '.zip':'application/zip', '.pdf':'application/pdf',
  '.ico':'image/x-icon', '.txt':'text/plain', '.mp4':'video/mp4', '.webm':'video/webm',
};

export const readJSON = file => JSON.parse(readFileSync(file, 'utf8'));

export async function serve({root, api, files = {}, port = 0, spa = true}) {
  root = realpathSync(root);
  const server = createServer(async (req, res) => {
    const send = (status, body, mime='application/json') => {
      res.writeHead(status, {'Content-Type':mime});
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      const url = new URL(req.url,'http://127.0.0.1');
      const path = decodeURIComponent(url.pathname);
      if (api && await api({req,res,url,path,send})) return;
      if (!['GET','HEAD'].includes(req.method)) return send(405, {error:'No writer on this fixture'});
      let file = Object.hasOwn(files,path) ? files[path] : resolve(root, '.'+path);
      if (!Object.hasOwn(files,path)) {
        if (file !== root && !file.startsWith(root+sep)) return send(404, {});
        if (statSync(file,{throwIfNoEntry:false})?.isDirectory()) file=join(file,'index.html');
        if (spa && !statSync(file,{throwIfNoEntry:false}) && req.headers.accept?.includes('text/html')) file=join(root,'index.html');
        if (!realpathSync(file).startsWith(root+sep)) return send(404, {});
      }
      const size=statSync(file).size;
      res.writeHead(200, {'Content-Type':types[extname(file)] ?? 'application/octet-stream','Content-Length':size});
      if (req.method==='HEAD') return res.end();
      const stream=createReadStream(file);
      res.on('close',()=>stream.destroy());
      stream.on('error',e=>res.destroy(e)).pipe(res);
    } catch(e) {
      if (!res.headersSent) send(e.code==='ENOENT' ? 404 : 400, {error:'Local fixture unavailable'});
      else res.destroy();
    }
  });
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return {base:'http://127.0.0.1:'+server.address().port, close:()=>{server.closeAllConnections();server.close()}};
}
