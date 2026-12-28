import { VIEWPORTS, inject, newContext, open } from './browser.js';
import { UserError, isTracker } from './net.js';
import { absolute, cssRefs, eachResource, moduleRefs, parseHtml, parseSrcset } from './rewrite.js';
import { Store, decodeText, isCss, isHtml, isJs, stripHash } from './store.js';

const MAX_BYTES = 60 * 1024 * 1024;
const MAX_FILES = 600;

/** Saves everything the browser downloads. `drain()` waits until all bodies are read. */
function recordAssets(context, store) {
  const documents = new Map();
  const pending = new Set();
  const track = (promise) => { const p = promise.catch(() => {}).finally(() => pending.delete(p)); pending.add(p); };
  context.on('response', (response) => {
    const request = response.request();
    const url = response.url();
    if (!/^https?:/.test(url)) return;
    const status = response.status();
    const headers = response.headers();
    if (status >= 300 && status < 400 && headers.location) {
      try { store.redirects.set(stripHash(url), new URL(headers.location, url).href); } catch { /* bad Location header */ }
      return;
    }
    if (Number(headers['content-length']) > MAX_BYTES) return;
    const type = headers['content-type'] || '';
    // Film and sound come in pieces, or stop before the end, so the whole file is fetched afterwards.
    if (request.method() === 'GET' && status === 206) store.unfinished.add(stripHash(url));
    if (request.method() === 'GET' && status === 200) {
      track(response.body().catch((error) => { store.unfinished.add(stripHash(url)); throw error; }).then((body) => {
        if (body.length > MAX_BYTES) return;
        store.add(url, body, type);
        if (request.resourceType() === 'document') { store.get(url).document = true; documents.set(stripHash(url), { body, contentType: type }); }
      }));
    } else if (request.method() === 'POST' && status >= 200 && status < 300 && /^(fetch|xhr)$/.test(request.resourceType())) {
      track(response.body().then((body) => { if (body.length <= MAX_BYTES) store.addPost(url, request.postData(), body, type, status); }));
    }
  });
  return { documents, drain: async () => { while (pending.size) await Promise.all([...pending]); } };
}

async function snapshotFrames(page, warnings, motion) {
  const script = inject('snapshot');
  const outer = await page.$$('iframe');
  for (const [i, handle] of outer.entries()) await handle.evaluate((el, n) => el.setAttribute('data-frame', n), i);
  const main = await page.evaluate(script);
  const frames = [];
  for (const handle of outer) {
    const frame = await handle.contentFrame().catch(() => null);
    const taken = frame && await Promise.race([frame.evaluate(script).catch(() => null), new Promise((r) => { setTimeout(r, 5000, null); })]);
    let recording = null;
    if (taken && motion) {
      recording = await frame.evaluate(() => window.__twinframe.log()).catch(() => null);
      if (recording) Object.assign(recording, { toggles: [], els: await frame.evaluate((names) => window.__twinframe.describe(names), motion.properties(recording)) });
    }
    frames.push(taken ? { ...taken, url: frame.url(), recording } : null);
    if (!taken) warnings.push('An iframe could not be read and is empty in the rebuild.');
  }
  warnings.push(...main.warnings);
  return { ...main, frames };
}

async function hover(page, tf) {
  const total = await page.evaluate(() => window.__twinframe.hoverTargets());
  for (let i = 0; i < total; i++) {
    await page.mouse.move(1, 1);
    const spot = await page.evaluate((n) => window.__twinframe.aim(n), i);
    if (!spot) continue;
    await tf('hoverPhase', 'hover-in', i);
    await page.mouse.move(spot.x, spot.y);
    await tf('hoverSettled');
    await tf('hoverPhase', 'hover-out', i);
    await page.mouse.move(1, 1);
    await tf('hoverSettled');
  }
}

/** Presses menus, tabs, sliders and the like, and notes what each press changes. */
async function press(context, page, tf, busy, touch) {
  // Only looking is allowed: nothing is sent and no other page is opened.
  await context.route('**/*', (route) => {
    const request = route.request();
    return request.method() === 'GET' && !(request.isNavigationRequest() && request.frame() === page.mainFrame()) ? route.fallback() : route.abort();
  });
  context.on('page', (popup) => popup.close().catch(() => {}));
  const address = () => page.url().split('#')[0];
  const home = address();
  await tf('clickStart', busy);
  const presses = [];
  const now = {};
  const queue = await tf('clickTargets');
  const deadline = Date.now() + 60000;
  const dead = []; // buttons that did nothing, such as the tab that is already open
  while ((queue.length || dead.length) && presses.length < 80 && Date.now() < deadline) {
    if (!queue.length) queue.push(...dead.splice(0).map((t) => ({ ...t, again: true })));
    const target = queue.shift();
    const { path, label } = target;
    const seen = new Set([JSON.stringify(now)]);
    for (let i = 0; i < 12; i++) {
      const spot = await tf('clickAim', path);
      if (!spot) break;
      const step = presses.length + 1;
      if (!touch) await page.mouse.move(spot.x, spot.y);
      await tf('clickBefore', step);
      await (touch ? page.touchscreen.tap(spot.x, spot.y) : page.mouse.click(spot.x, spot.y));
      const { change } = await tf('clickAfter');
      if (address() !== home) return presses;
      if (!Object.keys(change).length) { if (!i && !target.again) dead.push(target); break; }
      presses.push({ step, target: path, label, change });
      for (const [key, [was, is]] of Object.entries(change)) { if (!(key in now)) for (const s of [...seen]) { seen.delete(s); seen.add(JSON.stringify({ ...JSON.parse(s), [key]: was })); } now[key] = is; }
      const state = JSON.stringify(now);
      if (seen.has(state)) break;
      seen.add(state);
    }
    // What a press revealed, such as the entries of a menu, comes first, because it may disappear again.
    for (const t of (await tf('clickTargets')).reverse()) if (!queue.some((q) => q.path === t.path)) queue.unshift(t);
  }
  return presses;
}

/**
 * Loads the page at one size, records its motion if asked, and returns the finished DOM.
 * `closer` asks for a second look: { paths, hover } locates what starts these elements to 2 px and leaves out the rest.
 */
async function visit(browser, viewport, url, store, { analyse, motion, options, log, closer = null }) {
  const context = await newContext(browser, viewport, options);
  const warnings = [];
  try {
    const assets = recordAssets(context, store);
    await context.addInitScript(inject('recorder'));
    const page = await context.newPage();
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    await open(page, url, options.timeout);
    const finalUrl = page.url();
    const tf = (name, ...args) => page.evaluate(([n, a]) => window.__twinframe[n](...a), [name, args]);

    const inner = (name) => Promise.all(page.frames().slice(1).map((f) => Promise.race([f.evaluate((n) => window.__twinframe[n](), name).catch(() => {}), new Promise((r) => { setTimeout(r, 40000); })])));
    log(`${viewport}: recording page load`);
    await Promise.all([tf('load'), inner('load')]);
    await Promise.all([tf('idle'), inner('idle')]);
    await inner('pause');
    if (motion && analyse.unfinished(await tf('log'))) await tf('extend', 14000);
    log(`${viewport}: scrolling`);
    await tf('down');
    await tf('up');
    let recording = null;
    if (motion) {
      const early = await tf('log');
      const toggles = analyse.toggles(early);
      if (toggles.length) {
        const found = await tf('bisect', toggles.map(({ id, attr, name, from, to }) => ({ id, attr, name, from, to })));
        toggles.forEach((t, i) => { t.at = found[i]; });
      }
      if (viewport === 'desktop' && (!closer || closer.hover)) {
        log(`${viewport}: trying hover effects`);
        await hover(page, tf);
      }
      await tf('rest');
      recording = await tf('log');
      recording.toggles = toggles;
      recording.els = await tf('describe', analyse.properties(recording));
      if (recording.truncated) warnings.push(`${viewport}: the page changes so much that the motion log was cut short.`);
    } else {
      await tf('rest');
    }
    if (page.url() !== finalUrl && new URL(page.url()).origin !== new URL(finalUrl).origin) throw new UserError('The page navigated away while it was being recorded.');
    let styles = null;
    if (!closer) {
      await assets.drain();
      const sheets = [...store.entries.values()].filter((e) => isCss(e.mime)).map((e) => ({ url: e.url, text: decodeText(e) }));
      styles = await page.evaluate(`(${inject('styles').replace(/;\s*$/, '')})(${JSON.stringify(sheets)})`).catch((error) => { warnings.push(`${viewport}: the styles could not be read for the design tokens: ${error.message.split('\n')[0]}`); return null; });
    }
    const snapshot = closer ? null : await snapshotFrames(page, warnings, motion && analyse);
    await assets.drain();

    if (recording) {
      const probes = analyse.probes(recording).filter((p) => !closer || p.paths.some((x) => closer.paths.includes(x)));
      const second = await context.newPage();
      second.on('dialog', (d) => d.dismiss().catch(() => {}));
      await open(second, url, options.timeout);
      const again = (name, ...args) => second.evaluate(([n, a]) => window.__twinframe[n](...a), [name, args]);
      await again('load');
      if (probes.length) {
        log(`${viewport}: locating scroll triggers`);
        recording.triggers = await again('creep', probes, closer ? 2 : 5);
      }
      if (closer) return { recording };
      log(`${viewport}: trying buttons and menus`);
      const presses = await press(context, second, again, analyse.busy(recording), viewport === 'mobile');
      if (presses.length) {
        const clicked = await again('log');
        clicked.toggles = [];
        clicked.els = await again('describe', analyse.properties(clicked));
        recording.clicks = { presses, recording: clicked };
      }
      await assets.drain();
    }
    return { finalUrl, snapshot, styles, recording, warnings, document: assets.documents.get(stripHash(finalUrl)) };
  } catch (error) {
    // A script that leaves the page takes the recording with it.
    if (!/Execution context was destroyed/.test(error.message)) throw error;
    await new Promise((r) => { setTimeout(r, 1500); });
    const pages = context.pages().map((p) => p.url()).filter((u) => /^https?:/.test(u) && stripHash(u) !== stripHash(url));
    throw new UserError(`The page left itself while it was being recorded${pages.length ? ` and went to ${pages[0]}` : ''}, so there is nothing to copy. Some sites do this when a browser lacks something they need, such as a graphics card.`);
  } finally {
    await context.close();
  }
}

/** Downloads one file into the store. Returns its entry, or null. */
async function fetchFile(context, store, url, referer) {
  const response = await context.request.get(url, { headers: { referer }, timeout: 20000 }).catch(() => null);
  if (response?.status() !== 200 || Number(response.headers()['content-length']) > MAX_BYTES) return null;
  const body = await response.body().catch(() => null);
  if (!body || body.length > MAX_BYTES) return null;
  const final = stripHash(response.url());
  if (final !== url) store.redirects.set(url, final);
  store.add(final, body, response.headers()['content-type'] || '');
  return store.get(final);
}

/** A second try for a file that the finished copy asks for and does not have. */
export async function fetchAgain(browser, store, url, referer, options) {
  const context = await newContext(browser, 'desktop', options);
  try { return await fetchFile(context, store, url, referer); } finally { await context.close(); }
}

/** Records some elements of one page size again, with finer scroll steps. */
export async function recordAgain(browser, viewport, url, closer, { analyse, options, log }) {
  const { recording } = await visit(browser, viewport, url, new Store(), { analyse, motion: true, options, log, closer });
  return recording;
}

/** Downloads files that the page mentions but this browser never asked for. */
async function fillGaps(browser, store, roots, options) {
  const context = await newContext(browser, 'desktop', options);
  const queue = [];
  const seen = new Set();
  const want = (url, referer) => {
    const key = stripHash(url);
    if (seen.has(key)) return;
    seen.add(key);
    const entry = store.get(key);
    if (entry) scan(entry);
    else if (!isTracker(key)) queue.push({ url: key, referer });
  };
  const scanHtml = (html, base) => {
    const $ = parseHtml(html);
    const declared = $('base[href]').attr('href');
    const from = declared ? new URL(declared, base).href : base;
    eachResource($, (el, attr, kind) => {
      const value = el.attribs[attr];
      if (kind === 'css') for (const ref of cssRefs(value, from)) want(ref, base);
      else for (const ref of kind === 'srcset' ? parseSrcset(value).map((c) => c.url) : [value]) {
        const abs = absolute(ref, from);
        if (abs && el.name !== 'iframe') want(abs, base);
      }
    });
    $('style').each((_, el) => { for (const ref of cssRefs($(el).text(), $(el).attr('data-from') || from)) want(ref, base); });
  };
  const scanned = new Set();
  function scan(entry) {
    if (scanned.has(entry)) return;
    scanned.add(entry);
    if (isCss(entry.mime)) for (const ref of cssRefs(decodeText(entry), entry.url)) want(ref, entry.url);
    else if (isHtml(entry.mime) && entry.document) scanHtml(decodeText(entry), entry.url);
    else if (isJs(entry.mime)) {
      const source = decodeText(entry);
      if (/\b(import|export)\b/.test(source)) for (const ref of moduleRefs(source, entry.url)) if (/\.m?js(\?|$)/.test(ref)) want(ref, entry.url);
    }
  }
  try {
    for (const entry of [...store.entries.values()]) scan(entry);
    for (const { html, base } of roots) scanHtml(html, base);
    for (const url of store.unfinished) want(url, roots[0].base);
    let fetched = 0;
    const worker = async () => {
      while (queue.length && fetched < MAX_FILES) {
        const { url, referer } = queue.shift();
        fetched++;
        const entry = await fetchFile(context, store, url, referer);
        if (entry) scan(entry);
      }
    };
    while (queue.length && fetched < MAX_FILES) await Promise.all(Array.from({ length: 8 }, worker));
    return queue.length;
  } finally {
    await context.close();
  }
}

/** Captures one page at all sizes into the shared store. */
export async function capturePage(browser, url, store, { analyse, options, log }) {
  const warnings = [];
  const sizes = Object.keys(VIEWPORTS);
  // Side by side, because most of the time goes into waiting for the page.
  const settled = await Promise.allSettled(sizes.map((viewport) => {
    const motion = options.mode !== 'mirror' && (viewport === 'desktop' || !options.fast);
    return visit(browser, viewport, url, store, { analyse, motion, options, log });
  }));
  for (const result of settled) if (result.status === 'rejected') throw result.reason;
  const views = Object.fromEntries(sizes.map((viewport, i) => [viewport, settled[i].value]));
  const target = views.desktop.finalUrl;
  for (const [viewport, view] of Object.entries(views)) {
    if (new URL(view.finalUrl).pathname !== new URL(target).pathname) warnings.push(`${viewport}: the site sent this size to a different address (${view.finalUrl}).`);
    warnings.push(...view.warnings);
  }
  log('downloading files that were referenced but not loaded');
  const roots = Object.values(views).flatMap(({ snapshot }) => [snapshot, ...snapshot.frames.filter(Boolean)]).map(({ html, base }) => ({ html, base }));
  const left = await fillGaps(browser, store, roots, options);
  if (left) warnings.push(`${left} more referenced files were skipped because the limit of ${MAX_FILES} was reached.`);
  return { url, finalUrl: stripHash(target), origin: new URL(target).origin, title: views.desktop.snapshot.title, views, warnings };
}

const NO_CRAWL = /\/(log-?(in|out)|sign-?(in|out|up)|register|account|auth|cart|basket|checkout|payment|wp-admin|admin)\b/i;

export function crawlLinks(capture) {
  const $ = parseHtml(capture.views.desktop.snapshot.html);
  const found = new Set();
  $('a[href]').each((_, el) => {
    const abs = absolute(el.attribs.href, capture.views.desktop.snapshot.base);
    if (!abs) return;
    const u = new URL(abs);
    if (u.origin === capture.origin && !NO_CRAWL.test(u.pathname) && !/\.(pdf|zip|png|jpe?g|gif|svg|webp|mp4|mp3|docx?|xlsx?|dmg|exe)$/i.test(u.pathname)) found.add(stripHash(abs));
  });
  found.delete(capture.finalUrl);
  return [...found];
}
