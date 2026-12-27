// Web interface and job API.
import { fork } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError, parseTarget } from './net.js';
import { zipFolder } from './pipeline.js';
import { sendFile, serve } from './serve.js';
import { insideRoot } from './store.js';

const number = (value, fallback) => (Number.isFinite(Number(value)) && value !== '' && value !== undefined ? Number(value) : fallback);

export function configFrom(env = process.env) {
  const [from, to] = (env.TWINFRAME_COPY_PORTS || '').split('-').map(Number);
  return {
    host: env.HOST || '127.0.0.1',
    port: number(env.PORT, 4747),
    out: path.resolve(env.TWINFRAME_OUT || 'twinframe-out/runs'),
    blockPrivate: env.TWINFRAME_BLOCK_PRIVATE !== '0',
    password: env.TWINFRAME_PASSWORD || null,
    allowedHosts: (env.TWINFRAME_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    maxJobs: number(env.TWINFRAME_MAX_JOBS, 1),
    maxQueue: number(env.TWINFRAME_MAX_QUEUE, 5),
    maxPages: number(env.TWINFRAME_MAX_PAGES, 5),
    jobTimeout: number(env.TWINFRAME_JOB_TIMEOUT, 1200) * 1000,
    copyPorts: from && to >= from ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : null,
  };
}

const WORKER = fileURLToPath(new URL('./worker.js', import.meta.url));
const UI = fileURLToPath(new URL('./ui/', import.meta.url));
const PAGES = { '/': 'index.html', '/app.js': 'app.js', '/report-view.js': 'report-view.js', '/style.css': 'style.css' };
const HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
};
const RUN_ID = /^[0-9]{14}-[0-9a-f]{8}$/;

export async function startServer(config = configFrom()) {
  await mkdir(config.out, { recursive: true });
  const jobs = new Map();
  const queue = [];
  const digest = (text) => createHash('sha256').update(text).digest();
  // The user name is ignored. Digests have equal length, which the constant-time comparison needs.
  const authorised = (req) => {
    if (!config.password) return true;
    const sent = Buffer.from(/^Basic (\S+)$/.exec(req.headers.authorization || '')?.[1] || '', 'base64').toString();
    return timingSafeEqual(digest(sent.slice(sent.indexOf(':') + 1)), digest(config.password));
  };
  const copies = new Map();
  let active = 0;
  let closing = false;

  const summary = (job) => ({ id: job.id, url: job.url, status: job.status, error: job.error, created: job.created, options: job.options, log: job.log.slice(-1) });
  const emit = (job, event, data) => { for (const res of job.listeners) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const finish = (job) => {
    emit(job, 'status', { status: job.status, error: job.error });
    for (const res of job.listeners) res.end();
    job.listeners.clear();
  };

  async function work() {
    while (active < config.maxJobs && queue.length && !closing) {
      const job = queue.shift();
      active++;
      job.status = 'running';
      emit(job, 'status', { status: job.status });
      const child = fork(WORKER, { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      let stopped = null;
      job.stop = (reason) => {
        stopped = reason;
        child.kill();
        setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      };
      const clock = setTimeout(() => job.stop('The run took too long and was stopped.'), config.jobTimeout);
      child.on('message', (message) => {
        if (message.log) { job.log.push(message.log); emit(job, 'log', message.log); }
        if (message.done) job.status = 'done';
        if (message.error) { job.status = 'failed'; job.error = message.error; }
      });
      child.once('error', () => {});
      child.once('close', () => {
        clearTimeout(clock);
        if (job.status === 'running') { job.status = 'failed'; job.error = stopped ?? 'The run stopped unexpectedly. The server log has details.'; }
        active--;
        finish(job);
        work();
      });
      child.send({ url: job.url, options: { ...job.options, dir: path.join(config.out, job.id), blockPrivate: config.blockPrivate } });
    }
  }

  function createJob(body) {
    const url = parseTarget(body?.url);
    const { mode = 'both', pages = 1 } = body;
    if (!['both', 'mirror', 'rebuild'].includes(mode)) throw new UserError('Choose both, mirror or rebuild.');
    if (!Number.isInteger(pages) || pages < 1 || pages > config.maxPages) throw new UserError(`Pages must be between 1 and ${config.maxPages}.`);
    const id = `${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${randomBytes(4).toString('hex')}`;
    const job = { id, url, status: 'queued', error: null, created: new Date().toISOString(), options: { mode, pages, fast: body.fast === true, verify: body.verify !== false, baseline: body.baseline !== false }, log: [], listeners: new Set() };
    jobs.set(id, job);
    queue.push(job);
    work();
    return job;
  }

  async function listRuns() {
    const stored = [];
    for (const id of await readdir(config.out)) {
      if (!RUN_ID.test(id) || jobs.has(id)) continue;
      const report = await readFile(path.join(config.out, id, 'report.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (report) stored.push({ id, url: report.url, status: 'done', error: null, created: report.created, options: report.options, log: [] });
    }
    return [...[...jobs.values()].map(summary), ...stored].sort((a, b) => b.created.localeCompare(a.created));
  }

  /** Each copy runs on its own port and so on its own origin. Its scripts cannot reach this interface. */
  async function openCopy(id, build, hostname) {
    const key = `${id}/${build}`;
    if (!copies.has(key)) {
      const folder = insideRoot(config.out, key);
      if (!(await stat(folder).catch(() => null))?.isDirectory()) return null;
      const limit = config.copyPorts?.length ?? 12;
      if (copies.size >= limit) { const [oldest, server] = copies.entries().next().value; copies.delete(oldest); await server.close(); }
      const inUse = new Set([...copies.values()].map((s) => s.port));
      copies.set(key, await serve(folder, { host: config.host, allow: authorised, port: config.copyPorts?.find((p) => !inUse.has(p)) ?? 0 }));
    }
    return `http://${hostname}:${copies.get(key).port}/`;
  }

  const hostAllowed = (header) => {
    let host;
    try { host = new URL(`http://${header}`); } catch { return null; }
    const ok = ['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname) || config.allowedHosts.includes(host.hostname) || config.allowedHosts.includes(host.host);
    return ok ? host : null;
  };

  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    const json = (status, body) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    try {
      const { pathname } = new URL(req.url, 'http://x');
      if (pathname === '/healthz') return json(closing ? 503 : 200, { status: closing ? 'stopping' : 'ok', running: active, queued: queue.length });
      // Stops other sites from reaching this server through a host name they control.
      const host = hostAllowed(req.headers.host);
      if (!host) return json(421, { error: 'This host name is not allowed. Set TWINFRAME_ALLOWED_HOSTS.' });
      if (!authorised(req)) { res.setHeader('www-authenticate', 'Basic realm="TwinFrame"'); return json(401, { error: 'Enter the password of this server.' }); }
      if (req.headers.origin && !hostAllowed(req.headers.origin.replace(/^https?:\/\//, ''))) return json(403, { error: 'Cross-site requests are not allowed.' });

      if (req.method === 'POST') {
        // Browsers cannot send this type across sites without asking first.
        if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return json(415, { error: 'Send application/json.' });
        let text = '';
        for await (const part of req) { text += part; if (text.length > 10000) return json(413, { error: 'Request too large.' }); }
        let body;
        try { body = JSON.parse(text || '{}'); } catch { return json(400, { error: 'Invalid JSON.' }); }
        if (pathname === '/api/runs') {
          if (closing) return json(503, { error: 'The server is stopping.' });
          if (queue.length >= config.maxQueue) return json(429, { error: 'Too many runs are waiting. Try again when one has finished.' });
          return json(201, summary(createJob(body)));
        }
        const open = /^\/api\/runs\/([^/]+)\/open\/(mirror|rebuild)$/.exec(pathname);
        if (open && RUN_ID.test(open[1])) {
          const url = await openCopy(open[1], open[2], host.hostname);
          return url ? json(200, { url }) : json(404, { error: 'This build does not exist.' });
        }
        return json(404, { error: 'Not found.' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'Method not allowed.' });

      if (PAGES[pathname]) { const file = path.join(UI, PAGES[pathname]); return await sendFile(req, res, file, (await stat(file)).size); }
      if (pathname === '/api/runs') return json(200, { runs: await listRuns(), limits: { pages: config.maxPages } });
      const run = /^\/api\/runs\/([^/]+)(?:\/(.*))?$/.exec(pathname);
      if (!run || !RUN_ID.test(run[1])) return json(404, { error: 'Not found.' });
      const [, id, rest] = run;
      const job = jobs.get(id);
      if (rest === undefined) return job ? json(200, { ...summary(job), log: job.log }) : json(404, { error: 'This run does not exist.' });
      if (rest === 'events') {
        if (!job) return json(404, { error: 'This run is not active.' });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        for (const line of job.log) res.write(`event: log\ndata: ${JSON.stringify(line)}\n\n`);
        res.write(`event: status\ndata: ${JSON.stringify({ status: job.status, error: job.error })}\n\n`);
        if (job.status === 'done' || job.status === 'failed') return res.end();
        job.listeners.add(res);
        req.on('close', () => job.listeners.delete(res));
        return undefined;
      }
      if (job && job.status !== 'done') return json(409, { error: 'This run has not finished.' });
      const download = /^download\/(mirror|rebuild|all)$/.exec(rest);
      if (download) {
        res.setHeader('content-disposition', `attachment; filename="twinframe-${id}-${download[1]}.zip"`);
        if (download[1] === 'all') {
          const file = insideRoot(config.out, `${id}.zip`);
          const info = await stat(file).catch(() => null);
          return info ? await sendFile(req, res, file, info.size) : json(404, { error: 'This run has no zip.' });
        }
        const folder = insideRoot(config.out, `${id}/${download[1]}`);
        if (!(await stat(folder).catch(() => null))?.isDirectory()) return json(404, { error: 'This build does not exist.' });
        const zip = await zipFolder(folder, `${download[1]}/`);
        return res.writeHead(200, { 'content-type': 'application/zip', 'content-length': zip.length}).end(Buffer.from(zip.buffer, zip.byteOffset, zip.length));
      }
      // Only report data is served here. Copied pages never run on this origin.
      if (/^(report\.json|shots\/\d+\/[a-z-]+\.png)$/.test(rest)) {
        const file = insideRoot(config.out, `${id}/${rest}`);
        const info = await stat(file).catch(() => null);
        if (info?.isFile()) return await sendFile(req, res, file, info.size);
      }
      return json(404, { error: 'Not found.' });
    } catch (error) {
      if (error instanceof UserError) return json(400, { error: error.message });
      console.error(error);
      return res.headersSent ? res.destroy() : json(500, { error: 'Something went wrong on the server.' });
    }
  });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); });
  return {
    port: server.address().port,
    async close() {
      closing = true;
      for (const job of jobs.values()) if (job.status === 'running') job.stop('The server was stopped.');
      for (let i = 0; i < 100 && active; i++) await new Promise((r) => { setTimeout(r, 100); });
      for (const job of jobs.values()) finish(job);
      await Promise.all([...copies.values()].map((c) => c.close()));
      server.closeAllConnections();
      await new Promise((r) => { server.close(r); });
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = configFrom();
  if (!config.password && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    config.password = randomBytes(12).toString('base64url');
    console.log(`Others can reach this server, so it needs a password. Any user name works. Password: ${config.password}\nSet TWINFRAME_PASSWORD to choose your own.`);
  }
  const app = await startServer(config);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { if (stopping) process.exit(1); stopping = true; await app.close(); process.exit(0); });
  console.log(`TwinFrame is running at http://${config.host}:${app.port}`);
}
