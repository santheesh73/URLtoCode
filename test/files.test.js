import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildMirror } from '../src/build.js';
import { cssRefs, parseSrcset, rewriteCss, rewriteModule } from '../src/rewrite.js';
import { percent } from '../src/report.js';
import { recreate } from '../src/pipeline.js';
import { Store, insideRoot, localPath } from '../src/store.js';
import { openCopy, temp } from './helpers.js';

const SITE = 'https://a.test';

test('paths are safe on every file system', () => {
  assert.equal(localPath(`${SITE}/`, 'text/html', SITE), 'index.html');
  assert.equal(localPath(`${SITE}/css/site.php`, 'text/css', SITE), 'css/site.php.css');
  assert.equal(localPath('https://cdn.test:8080/x.js', 'text/javascript', SITE), '_ext/cdn.test_8080/x.js');
  for (const evil of ['/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fx', '/a%5c..%5c..%5cx', '/con', '/a%00b', '/a:b*?.png', '/_twin/runtime.js', '/serve.mjs']) {
    const path = localPath(SITE + evil, '', SITE);
    assert.doesNotMatch(path, /(^|\/)\.\.(\/|$)|[\u0000-\u001f<>:"\\|?*]|^\/|^(con|serve\.mjs)$|^_twin\//i, `${evil} became ${path}`);
    insideRoot('/tmp/x', path);
  }
  assert.throws(() => insideRoot('/tmp/x', '../y'));
  assert.throws(() => insideRoot('/tmp/x', '/etc/passwd'));
});

test('two URLs never share a file', () => {
  const store = new Store();
  const urls = ['/img?a=1', '/img?a=2', '/IMG?a=1', '/img/deep', '/x.js', '/X.js', '/x.js/y'].map((p) => SITE + p);
  for (const u of urls) store.add(u, Buffer.from(u), 'image/png');
  store.assign(SITE);
  const paths = urls.map((u) => store.pathOf(u).toLowerCase());
  assert.equal(new Set(paths).size, urls.length);
  assert.equal(store.pathOf(urls[0]), 'img.png');
  for (const a of paths) for (const b of paths) assert.ok(!b.startsWith(a + '/'), `${a} is a file and a folder`);
});

test('css, srcset and module references are rewritten', () => {
  const link = (u) => `L(${new URL(u).pathname})`;
  assert.equal(rewriteCss('a{b:url( "x.png#i" )} @import "y.css"; c{content:"url(no.png)"} /* url(no.png) */ d{e:url(data:image/png;base64,AA)}', `${SITE}/s/`, link),
    'a{b:url("L(/s/x.png)#i")} @import "L(/s/y.css)"; c{content:"url(no.png)"} /* url(no.png) */ d{e:url(data:image/png;base64,AA)}');
  assert.deepEqual(cssRefs('a{b:image-set("p.avif" type("image/avif"), url(q.png) 2x)}', `${SITE}/`), [`${SITE}/p.avif`, `${SITE}/q.png`]);
  assert.deepEqual(parseSrcset('a.png?x=1,2 1x, b.png 2x').map((s) => s.url), ['a.png?x=1,2', 'b.png']);
  assert.equal(rewriteModule('import a from "./m.js"; import("/n.js"); export * from "https://a.test/o.js";', `${SITE}/d/x.js`, link),
    'import a from "L(/d/m.js)"; import("L(/n.js)"); export * from "L(/o.js)";');
});

test('scores are rounded down', () => {
  assert.equal(percent(0.99996), 99.99);
  assert.equal(percent(0.9999999), 99.99);
  assert.equal(percent(1), 100);
  assert.equal(percent(0.57), 57);
  assert.equal(percent(null), null);
});

test('the mirror finds files of a host that the page only uses at its own address', async () => {
  const { createServer } = await import('node:http');
  const start = async (answer) => { const s = createServer(answer).listen(0, '127.0.0.1'); await new Promise((r) => { s.once('listening', r); }); return s; };
  const cdn = await start((q, r) => {
    r.setHeader('access-control-allow-origin', '*');
    if (q.url === '/hum.wav') {
      const wav = Buffer.alloc(4044);
      wav.write('RIFF', 0); wav.writeUInt32LE(4036, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(4000, 40);
      r.setHeader('content-type', 'audio/wav');
      r.setHeader('accept-ranges', 'bytes');
      if (q.headers.range) { r.statusCode = 206; r.setHeader('content-range', 'bytes 0-4043/4044'); }
      return r.end(wav);
    } r.setHeader('content-type', 'application/json'); return r.end('{"word":"from the other host"}');
  });
  const site = await start((q, r) => {
    if (q.url !== '/') { r.statusCode = 404; return r.end(); }
    r.setHeader('content-type', 'text/html');
    return r.end(`<!doctype html><title>Hosts</title><p>waiting</p><script>
      const host = location.port === '${site.address().port}' ? 'http://127.0.0.1:${cdn.address().port}' : '';
      fetch(host + '/data/word.json').then((r) => r.json()).then((d) => { document.querySelector('p').textContent = d.word; });
      const hum = document.createElement('audio'); hum.oncanplay = () => { document.title = 'plays'; }; hum.src = host + '/hum.wav'; document.body.append(hum);</script>`);
  });
  const dir = await temp();
  try {
    await recreate(`http://127.0.0.1:${site.address().port}/`, { mode: 'mirror', verify: false, fast: true, dir });
    site.close(); cdn.close();
    const c = await openCopy(path.join(dir, 'mirror'), '/');
    try {
      assert.equal(await c.page.textContent('p'), 'from the other host');
      await c.page.waitForFunction(() => document.title === 'plays', null, { timeout: 5000 });
      assert.equal(c.foreign.length, 0);
    } finally { await c.close(); }
  } finally { site.close(); cdn.close(); await rm(dir, { recursive: true, force: true }); }
});

test('the mirror keeps the desktop page whichever screen was answered first', async () => {
  const url = 'https://a.test/';
  const html = (word) => ({ body: Buffer.from(`<!doctype html><html><head><title>${word}</title></head><body><${word}></${word}></body></html>`), contentType: 'text/html' });
  const store = new Store();
  for (const word of ['aside', 'main']) store.add(url, html(word).body, 'text/html');
  store.get(url).document = true;
  store.assign('https://a.test');
  const out = await mkdtemp(path.join(tmpdir(), 'twinframe-'));
  try {
    await buildMirror(store, [{ finalUrl: url, views: { desktop: { document: html('main') }, tablet: { document: html('main') }, mobile: { document: html('aside') } } }], out);
    assert.match(await readFile(path.join(out, 'index.html'), 'utf8'), /<main>/);
    assert.match(await readFile(path.join(out, '_twin/mobile/index.html'), 'utf8'), /<aside>/);
  } finally { await rm(out, { recursive: true, force: true }); }
});
