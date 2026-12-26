import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cssRefs, parseSrcset, rewriteCss, rewriteModule } from '../src/rewrite.js';
import { percent } from '../src/report.js';
import { Store, insideRoot, localPath } from '../src/store.js';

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
