import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';

export class UserError extends Error {}

export function parseTarget(input) {
  let text = String(input ?? '').trim();
  if (!text) throw new UserError('Enter a URL.');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text) || /^[^/:]+:\d+(\/|$)/.test(text)) text = 'https://' + text;
  let url;
  try { url = new URL(text); } catch { throw new UserError(`Not a valid URL: ${input}`); }
  if (!/^https?:$/.test(url.protocol)) throw new UserError('Only http and https URLs can be copied.');
  if (url.username || url.password) throw new UserError('URLs with a user name or password are not accepted.');
  url.hash = '';
  return url.href;
}

const TRACKERS = `google-analytics.com googletagmanager.com analytics.google.com doubleclick.net googlesyndication.com
googleadservices.com adservice.google.com connect.facebook.net hotjar.com hotjar.io clarity.ms segment.com segment.io mixpanel.com
amplitude.com fullstory.com heap.io heapanalytics.com mouseflow.com crazyegg.com plausible.io matomo.cloud
quantserve.com scorecardresearch.com bat.bing.com snap.licdn.com px.ads.linkedin.com analytics.tiktok.com
ads-twitter.com static.ads-twitter.com analytics.twitter.com criteo.com criteo.net taboola.com outbrain.com
nr-data.net newrelic.com bugsnag.com sentry.io browser-intake-datadoghq.com cloudflareinsights.com
adnxs.com adsrvr.org amazon-adsystem.com pixel.wp.com stats.wp.com posthog.com vercel-insights.com
va.vercel-scripts.com`.split(/\s+/);

export function isTracker(url) {
  let host;
  try { host = new URL(url).hostname; } catch { return false; }
  return TRACKERS.some((t) => host === t || host.endsWith('.' + t));
}

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, prefix, 'ipv4');
// 64:ff9b::/96, 2002::/16 and 2001::/32 embed IPv4 addresses, so they could smuggle a private one.
for (const [address, prefix] of [
  ['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:db8::', 32],
  ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) blocked.addSubnet(address, prefix, 'ipv6');

export function isPrivateAddress(ip) {
  const family = net.isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

/** Resolves a host and returns one address that is safe to connect to. Throws when any answer is private. */
export async function resolvePublic(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new UserError(`Refused: ${host} is a private or reserved address.`);
    return host;
  }
  if (/(^|\.)(localhost|local|internal|localdomain)\.?$/i.test(host)) throw new UserError(`Refused: ${host} is an internal name.`);
  const answers = await dns.lookup(host, { all: true });
  if (answers.some((a) => isPrivateAddress(a.address))) throw new UserError(`Refused: ${host} resolves to a private address.`);
  return answers[0].address;
}

export function upstreamProxy(env = process.env) {
  return env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || null;
}

/**
 * Forward proxy that refuses private addresses. All browser traffic passes through it, so redirects,
 * subresources and WebSockets are checked too, and the address that was checked is the one connected to.
 */
export async function startGuardProxy({ upstream = upstreamProxy() } = {}) {
  const allowed = new Set();
  const refused = [];
  const up = upstream ? new URL(upstream) : null;

  async function target(host, port) {
    if (allowed.has(`${host}:${port}`)) return { host, direct: true };
    try {
      return { host: await resolvePublic(host), direct: !up };
    } catch (error) {
      // Behind a corporate proxy, names may only resolve there. Literal addresses never reach this branch.
      if (up && !(error instanceof UserError)) return { host, direct: false };
      refused.push(`${host}:${port}`);
      throw error;
    }
  }
  const auth = up?.username ? { 'proxy-authorization': 'Basic ' + Buffer.from(`${decodeURIComponent(up.username)}:${decodeURIComponent(up.password)}`).toString('base64') } : {};
  const upPort = up ? Number(up.port) || (up.protocol === 'https:' ? 443 : 80) : 0;

  const server = http.createServer(async (req, res) => {
    const fail = (code, message) => { if (!res.headersSent) res.writeHead(code, { 'content-type': 'text/plain', 'x-twinframe-refused': '1' }); res.end(message); };
    try {
      const url = new URL(req.url);
      const port = url.port || 80;
      const to = await target(url.hostname, port);
      const headers = { ...req.headers };
      delete headers['proxy-connection'];
      const options = to.direct
        ? { host: to.host, port, path: url.pathname + url.search }
        : { host: up.hostname, port: upPort, path: url.href, createConnection: up.protocol === 'https:' ? () => tls.connect({ host: up.hostname, port: upPort, servername: up.hostname }) : undefined };
      const out = http.request({ ...options, method: req.method, headers: to.direct ? headers : { ...headers, ...auth } }, (r) => {
        res.writeHead(r.statusCode, r.headers);
        r.pipe(res);
      });
      out.on('error', (e) => fail(502, e.message));
      req.pipe(out);
    } catch (error) { fail(403, error.message); }
  });

  server.on('connect', async (req, client, head) => {
    client.on('error', () => {});
    try {
      const { hostname, port } = new URL('http://' + req.url);
      const realPort = Number(port) || (req.url.endsWith(':80') ? 80 : 443);
      const to = await target(hostname, realPort);
      const secure = !to.direct && up.protocol === 'https:';
      const socket = to.direct ? net.connect(realPort, to.host)
        : secure ? tls.connect({ host: up.hostname, port: upPort, servername: up.hostname }) : net.connect(upPort, up.hostname);
      socket.on('error', () => client.destroy());
      client.on('close', () => socket.destroy());
      socket.on('close', () => client.destroy());
      socket.once(secure ? 'secureConnect' : 'connect', () => {
        if (to.direct) client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        else socket.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n${auth['proxy-authorization'] ? `Proxy-Authorization: ${auth['proxy-authorization']}\r\n` : ''}\r\n`);
        if (head.length) socket.write(head);
        socket.pipe(client);
        client.pipe(socket);
      });
    } catch { client.end('HTTP/1.1 403 Forbidden\r\nX-Twinframe-Refused: 1\r\n\r\n'); }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    allow: (host, port) => allowed.add(`${host}:${port}`),
    refused,
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
