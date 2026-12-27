// Static file server with range requests. No dependencies: each copy ships this file as serve.mjs.
import { createReadStream, realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', xml: 'application/xml', zip: 'application/zip',
};
export const typeOf = (file) => TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';

async function find(root, pathname) {
  let relative;
  try { relative = decodeURIComponent(pathname); } catch { return null; }
  if (relative.includes('\0')) return null;
  const full = path.resolve(root, '.' + path.posix.normalize('/' + relative.replace(/\\/g, '/')));
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  const candidates = pathname.endsWith('/') ? [path.join(full, 'index.html')] : [full, full + '.html', path.join(full, 'index.html')];
  for (const file of candidates) {
    const info = await stat(file).catch(() => null);
    if (info?.isFile()) return { file, size: info.size };
  }
  return null;
}

export async function sendFile(req, res, file, size, headers = {}) {
  const base = { 'content-type': typeOf(file), 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers };
  // A page may load files whose type was unknown at capture time. The browser has to be free to detect those.
  if (base['content-type'] === 'application/octet-stream') { delete base['content-type']; delete base['x-content-type-options']; }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); } else start = Math.max(0, size - Number(range[2]));
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }).end(); return; }
    status = 206;
    base['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  res.writeHead(status, { ...base, 'content-length': Math.max(0, end - start + 1) });
  if (req.method === 'HEAD' || size === 0) res.end();
  else createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

export function serve(folder, { port = 0, host = '127.0.0.1', allow = () => true } = {}) {
  const root = path.resolve(folder);
  const server = http.createServer(async (req, res) => {
    if (!allow(req)) { res.writeHead(401, { 'www-authenticate': 'Basic realm="TwinFrame"' }).end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    const found = await find(root, req.url.split(/[?#]/)[0]);
    if (found) await sendFile(req, res, found.file, found.size);
    else res.writeHead(404, { 'content-type': 'text/plain' }).end('Not captured');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve({
      port: server.address().port,
      url: `http://${host}:${server.address().port}`,
      close: () => { server.closeAllConnections(); return new Promise((r) => { server.close(r); }); },
    }));
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const { url } = await serve(process.argv[2] && !/^\d+$/.test(process.argv[2]) ? process.argv[2] : here, { port: Number(process.env.PORT || process.argv.find((a) => /^\d+$/.test(a)) || 4173) });
  console.log(`Serving at ${url}`);
}
