import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { rm } from 'node:fs/promises';
import { launch, newContext, open } from '../src/browser.js';
import { isPrivateAddress, parseTarget, resolvePublic, startGuardProxy } from '../src/net.js';
import { recreate } from '../src/pipeline.js';
import { startFixtures } from './fixtures/server.js';
import { temp } from './helpers.js';

let site;
let out;
before(async () => { site = await startFixtures(); out = await temp(); });
after(async () => { site.close(); await rm(out, { recursive: true, force: true }); });

test('private addresses are recognised in every spelling', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '2002:7f00:1::']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['1.1.1.1', '172.32.0.1', '2606:4700::1111', '::ffff:1.1.1.1']) assert.equal(isPrivateAddress(ip), false, ip);
  for (const url of ['http://2130706433/', 'http://0x7f.1/', 'http://[::ffff:127.0.0.1]/', 'http://127.1/', 'http://localhost./', 'http://metadata.google.internal/']) await assert.rejects(resolvePublic(new URL(url).hostname), /Refused/, url);
});

test('only web addresses are accepted', () => {
  for (const bad of ['', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://a.test/', 'https://user:pw@a.test/']) assert.throws(() => parseTarget(bad));
  assert.equal(parseTarget('a.test/x#y'), 'https://a.test/x');
});

test('a private URL is refused when blocking is on', async () => {
  await assert.rejects(recreate(`${site.url}/plain/`, { out, blockPrivate: true }), /private or reserved address/);
});

test('blocking also covers redirects, subresources, API requests and WebSockets', async () => {
  let hits = 0;
  const secret = http.createServer((req, res) => { hits++; res.end('secret'); });
  secret.on('upgrade', (req, socket) => { hits++; socket.destroy(); });
  await new Promise((r) => { secret.listen(0, '127.0.0.1', r); });
  const inner = `127.0.0.1:${secret.address().port}`;
  const outer = http.createServer((req, res) => {
    if (req.url === '/jump') res.writeHead(302, { location: `http://${inner}/` }).end();
    else res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>x</title><img src="http://${inner}/i.png"><img src="/jump"><iframe src="http://${inner}/f"></iframe><script>fetch("http://${inner}/a").catch(()=>{});new WebSocket("ws://${inner}/")</script>`);
  });
  await new Promise((r) => { outer.listen(0, '127.0.0.1', r); });
  const session = await launch({ blockPrivate: true });
  try {
    session.guard.allow('127.0.0.1', outer.address().port);
    const context = await newContext(session.browser, 'desktop');
    const page = await context.newPage();
    await open(page, `http://127.0.0.1:${outer.address().port}/`);
    await page.waitForTimeout(500);
    await context.request.get(`http://${inner}/gap`).catch(() => {});
    await assert.rejects(open(page, `http://127.0.0.1:${outer.address().port}/jump`), /private or reserved address/);
    assert.equal(hits, 0);
    assert.ok(session.guard.refused.length >= 4);
  } finally {
    await session.close();
    for (const s of [secret, outer]) { s.closeAllConnections(); s.close(); }
  }
});

test('the guard refuses tunnels to private addresses', async () => {
  const guard = await startGuardProxy({ upstream: null });
  try {
    const answer = await new Promise((resolve, reject) => {
      const s = net.connect(new URL(guard.url).port, '127.0.0.1', () => s.write('CONNECT 169.254.169.254:443 HTTP/1.1\r\n\r\n'));
      s.once('data', (d) => { resolve(String(d)); s.destroy(); });
      s.once('error', reject);
    });
    assert.match(answer, /^HTTP\/1\.1 403/);
  } finally { guard.close(); }
});

test('pages that cannot be copied fail with a reason', async () => {
  await assert.rejects(recreate(`${site.url}/broken`, { out }), /HTTP 404/);
  await assert.rejects(recreate(`${site.url}/leaves`, { out }), /left itself.*\/unsupported/);
  await assert.rejects(recreate(`${site.url}/challenge`, { out }), /does not bypass bot protection/);
  await assert.rejects(recreate('http://127.0.0.1:1/', { out }), /Could not open the page/);
});
