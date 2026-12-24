import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, extname } from 'node:path';
import { parseArgs } from 'node:util';
import { Worker } from './worker.mjs';

const { values } = parseArgs({
  options: {
    ftf: { type: 'string' },
    port: { type: 'string', default: '4173' },
    offline: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
if (values.help) {
  console.log('terrain-preview [--port 4173] [--ftf <checkout> [--offline]]');
  process.exit(0);
}
const root = fileURLToPath(new URL('../build/web/', import.meta.url));
const worker = values.ftf ? new Worker(values.ftf, values.offline) : null;
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.tpv': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
let last;
const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  const send = (code, body, type = 'text/plain; charset=utf-8') => {
    res.writeHead(code, {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-cache',
    });
    res.end(body);
  };
  const local = '127.0.0.1:' + server.address().port;
  if (req.headers.host !== local || (req.headers.origin && req.headers.origin !== 'http://' + local))
    return send(403, 'Local origin required');
  try {
    if (path === '/api/status') {
      return send(
        200,
        JSON.stringify({ state: worker?.state ?? 'offline', version: worker?.version, error: worker?.error }),
        'application/json'
      );
    }
    if (path === '/api/grid' && req.method === 'POST') {
      if (!worker) return send(409, 'No FTF host');
      if (req.headers['content-type'] !== 'application/json') return send(415, 'JSON required');
      let data = '';
      req.setEncoding('utf8');
      for await (const s of req) {
        data += s;
        if (data.length > 1050000) return send(413, 'Preset too large');
      }
      if (last?.request !== data) {
        if (worker.state !== 'ready') return send(409, 'FTF worker ' + worker.state);
        last = { request: data, bytes: await worker.sample(JSON.parse(data)) };
      }
      return send(200, last.bytes, mime['.tpv']);
    }
    const file = path === '/' ? '/index.html' : decodeURIComponent(path);
    if (
      req.method !== 'GET' ||
      !/^\/(?:[\w-]+\/)*[\p{L}\p{N}_ .()-]+\.\w+$/u.test(file) ||
      !mime[extname(file)]
    )
      return send(404, 'Not found');
    send(200, await readFile(join(root, file)), mime[extname(file)]);
  } catch (e) {
    send(e.code === 'ENOENT' ? 404 : 400, e.message);
  }
});

server.on('error', (err) => {
  console.error(err.message);
  process.exit(1);
});
server.listen(Number(values.port), '127.0.0.1', async () => {
  console.log('Terrain Preview   http://127.0.0.1:' + server.address().port);
  try {
    await worker?.start();
  } catch (e) {
    worker.fail(e.message);
    console.error(e.message);
  }
});
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    worker?.close();
    server.close();
    server.closeAllConnections();
  });
