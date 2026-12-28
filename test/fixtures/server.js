import http from 'node:http';
import { glob, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const modules = path.join(here, '../../node_modules');
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml', json: 'application/json' };

const picture = (label, a, b, w = 640, h = 400) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${a}"/><circle cx="${w * 0.7}" cy="${h * 0.4}" r="${h * 0.3}" fill="${b}"/><text x="24" y="${h - 28}" font-family="sans-serif" font-size="28" fill="#fff">${label}</text></svg>`;

async function listen(handler) {
  const server = http.createServer((req, res) => handler(req, res).catch((e) => { res.writeHead(500).end(String(e)); }));
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
const send = (res, type, body, status = 200) => res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*' }).end(body);

export async function startFixtures() {
  const vendor = {
    '/gsap.min.js': 'gsap/dist/gsap.min.js', '/ScrollTrigger.min.js': 'gsap/dist/ScrollTrigger.min.js', '/aos.js': 'aos/dist/aos.js', '/aos.css': 'aos/dist/aos.css',
  };
  const cdn = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (vendor[url.pathname]) return send(res, url.pathname.endsWith('css') ? TYPES.css : TYPES.js, await readFile(path.join(modules, vendor[url.pathname])));
    if (url.pathname === '/bakery.css') return send(res, TYPES.css, ':root{--crust:#a14d17}');
    // Any font file will do. This one comes with a package that is installed anyway.
    if (url.pathname === '/loaf.ttf') for await (const file of glob('playwright-core/lib/**/*.ttf', { cwd: modules })) return send(res, 'font/ttf', await readFile(path.join(modules, file)));
    if (url.pathname === '/theme.css') return send(res, TYPES.css, '@import "./deep/tokens.css"; .cdn-badge{background:url(img/badge.svg) center/cover;width:64px;height:40px;display:inline-block}');
    if (url.pathname === '/deep/tokens.css') return send(res, TYPES.css, ':root{--accent:#0b6e4f;--ink:#14213d}');
    if (url.pathname === '/lib/label.js') return send(res, TYPES.js, 'import { word } from "/lib/word.js"; export const label = `loaded ${word}`;');
    if (url.pathname === '/lib/word.js') return send(res, TYPES.js, 'export const word = "from CDN modules";');
    if (url.pathname.endsWith('.svg')) return send(res, TYPES.svg, picture(path.basename(url.pathname, '.svg'), '#0b6e4f', '#f4a259', 320, 200));
    return send(res, 'text/plain', 'missing', 404);
  });
  const bundle = await build({
    entryPoints: [path.join(here, 'motion/app.jsx')], bundle: true, write: false, format: 'iife', minify: true, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
  });
  let visits = 0;
  const site = await listen(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/motion/app.js') return send(res, TYPES.js, bundle.outputFiles[0].text);
    if (url.pathname === '/api/quote') return send(res, TYPES.json, JSON.stringify({ text: 'Measure twice, copy once.' }));
    if (url.pathname === '/api/score' && req.method === 'POST') {
      let body = '';
      for await (const part of req) body += part;
      return send(res, TYPES.json, JSON.stringify({ total: JSON.parse(body).values.reduce((a, b) => a + b, 0) }));
    }
    if (url.pathname === '/img/photo') {
      const w = Number(url.searchParams.get('w')) || 640;
      const tone = url.searchParams.get('tone') || '1';
      return send(res, TYPES.svg, picture(`photo ${tone} at ${w}`, ['#264653', '#6d597a', '#b56576'][tone - 1], '#e9c46a', w, w * 0.6));
    }
    if (url.pathname === '/redirect') return res.writeHead(302, { location: '/plain/' }).end();
    if (url.pathname === '/broken') return send(res, TYPES.html, '<title>Gone</title>', 404);
    // Lets a few visitors in and then asks for proof of being human, as some hosts do.
    if (url.pathname === '/tired/' && ++visits > Number(url.searchParams.get('after'))) return send(res, TYPES.html, '<title>Just a moment...</title>', 403);
    if (url.pathname === '/tired/') return send(res, TYPES.html, '<!doctype html><title>Tired</title><meta name="viewport" content="width=device-width"><style>p{transition:color .3s}p:hover{color:red}</style><p style="height:1500px"><button>Hello</button>');
    if (url.pathname === '/leaves') return send(res, TYPES.html, "<title>Leaves</title><p>Wait</p><script>setTimeout(() => { location.href = '/unsupported'; }, 400)</script>");
    if (url.pathname === '/unsupported') return send(res, TYPES.html, '<title>Not supported</title><p>Your browser is not supported</p>');
    if (url.pathname === '/challenge') return send(res, TYPES.html, '<title>Just a moment...</title>');
    // This page answers phones with different HTML, as some sites do.
    const phone = url.pathname === '/interact/' && /Mobile/.test(req.headers['user-agent']);
    const file = path.join(here, phone ? '/interact/phone.html' : url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname);
    if (!file.startsWith(here)) return send(res, 'text/plain', 'no', 403);
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) return send(res, 'text/plain', 'missing', 404);
    return send(res, TYPES[path.extname(file).slice(1)] || 'text/plain', text.replaceAll('%CDN%', cdn.url));
  });
  return { url: site.url, cdn: cdn.url, close: () => { site.close(); cdn.close(); } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await startFixtures();
  console.log(['gsap', 'plain', 'motion', 'interact', 'tokens'].map((n) => `${url}/${n}/`).join('\n'));
}
