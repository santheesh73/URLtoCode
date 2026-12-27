import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { inject } from './browser.js';
import { parseHtml, relativeLink, rewriteCss, rewriteDocument, rewriteImportMap, rewriteModule } from './rewrite.js';
import { decodeText, hash, insideRoot, isCss, isJs, stripHash } from './store.js';
import { joinDeclarations, parseDeclarations } from './values.js';

const POLICY = {
  mirror: "default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; form-action 'none'; base-uri 'none'",
  rebuild: "default-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'none'; base-uri 'none'",
};
const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const scriptJson = (value, space) => JSON.stringify(value, null, space).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

function writer(root) {
  return async (relative, content) => {
    const file = insideRoot(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  };
}

/** Tags every copy gets. There is deliberately no switch for these. */
function seal($, file, source, build, extra = '', first = '') {
  $('meta[charset], meta[name="robots" i]').remove();
  // Media queries answer for a 980 px page until the viewport tag is parsed, so it has to come before any script.
  const viewport = $('meta[name="viewport" i]').toArray().map((el) => $.html(el)).join('');
  $('meta[name="viewport" i]').remove();
  $('head').prepend(`<meta charset="utf-8">${viewport}${first}<meta http-equiv="Content-Security-Policy" content="${escapeAttr(POLICY[build])}"><meta name="robots" content="noindex, nofollow"><meta name="generator" content="TwinFrame ${build} of ${escapeAttr(source)}"><script src="${relativeLink(file, '_twin/guard.js')}"></script>${extra}`);
}

/** The order of tags and classes, which tells whether two answers are different pages or the same page with new tokens. */
const skeleton = ($) => $('body *').not('script, style, noscript').toArray().map((el) => `${el.name}.${el.attribs.class ?? ''}`).join('\n');

async function finish(write, root, store, pages) {
  await write('_twin/guard.js', inject('guard'));
  await copyFile(fileURLToPath(new URL('./serve.js', import.meta.url)), path.join(root, 'serve.mjs'));
  const entry = store.pathOf(pages[0].finalUrl);
  if (entry !== 'index.html' && !pages.some((p) => store.pathOf(p.finalUrl) === 'index.html')) {
    const link = relativeLink('index.html', entry).replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
    const $ = parseHtml(`<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0;url=${escapeAttr(link)}"><title>Copy</title></head><body><a href="${escapeAttr(link)}">Open the copy</a></body></html>`);
    seal($, 'index.html', pages[0].finalUrl, 'rebuild');
    await write('index.html', $.html());
  }
}

const pageLinks = (store, pages, file) => (abs) => {
  const target = pages.find((p) => p.finalUrl === store.resolve(abs) || p.url === stripHash(abs));
  if (!target) return null;
  const i = abs.indexOf('#');
  return relativeLink(file, store.pathOf(target.finalUrl)).replace(/(^|\/)index\.html$/, '$1') + (i < 0 ? '' : abs.slice(i));
};

export async function buildMirror(store, pages, root) {
  const write = writer(root);
  await mkdir(root, { recursive: true });

  const urls = {};
  const natural = (url, file) => {
    const u = new URL(url);
    try { return u.origin === store.origin && !u.search && decodeURIComponent(u.pathname.slice(1)) === file; } catch { return false; }
  };
  for (const url of [...store.entries.keys(), ...store.redirects.keys()]) if (store.get(url) && !natural(url, store.pathOf(url))) urls[url] = store.pathOf(url);
  const posts = [];
  for (const [i, post] of [...store.posts.values()].entries()) {
    const file = `_twin/post/${i}`;
    await write(file, post.body);
    posts.push({ url: post.url, data: post.data, file, status: post.status, type: post.contentType });
  }
  await write('_twin/map.js', `window.__TWIN__ = ${scriptJson({ origin: store.origin, urls, posts }, 1)};\n`);
  await write('_twin/shim.js', inject('shim'));

  for (const entry of store.entries.values()) {
    const file = store.pathOf(entry.url);
    const link = (abs) => relativeLink(file, store.pathOf(abs));
    if (isCss(entry.mime)) await write(file, rewriteCss(decodeText(entry), entry.url, link));
    else if (isJs(entry.mime)) {
      const source = decodeText(entry);
      const isModule = /\b(import|export)\b/.test(source);
      await write(file, isModule ? rewriteModule(source, entry.url, (abs) => (store.get(abs) ? link(abs) : null)) : entry.body);
    } else if (entry.document) {
      // The store holds whichever screen was answered first, so each screen's own answer is used instead.
      const views = pages.find((p) => p.finalUrl === entry.url)?.views;
      const main = parseHtml(decodeText({ ...entry, ...views?.desktop.document }));
      const own = {};
      for (const size of ['tablet', 'mobile']) {
        const other = views?.[size].document;
        const $ = other && parseHtml(decodeText({ ...entry, ...other }));
        if ($ && skeleton($) !== skeleton(main)) own[size] = $;
      }
      const prepare = async ($, name, first) => {
        const declared = $('base[href]').attr('href');
        const base = declared ? new URL(declared, entry.url).href : entry.url;
        rewriteDocument($, { base, link, page: pageLinks(store, pages, file) });
        $('script[type="importmap"]').each((_, el) => { $(el).text(rewriteImportMap($(el).text(), base, link)); });
        $('script[type="module"]:not([src])').each((_, el) => { $(el).text(rewriteModule($(el).text(), base, (abs) => (store.get(abs) ? link(abs) : null))); });
        const up = path.posix.relative(path.posix.dirname(file), '.') || '.';
        seal($, file, entry.url, 'mirror', `<script src="${relativeLink(file, '_twin/map.js')}"></script><script>Object.assign(window.__TWIN__, ${scriptJson({ root: up + '/', base: declared ? base : null })})</script><script src="${relativeLink(file, '_twin/shim.js')}"></script>`, first && `<script>${first}</script>`);
        await write(name, $.html());
      };
      // The site sends other HTML to small screens. That page is kept beside this one and takes over its address.
      const names = Object.fromEntries(Object.keys(own).map((size) => [size, `_twin/${size}/${file}`]));
      for (const [size, $] of Object.entries(own)) await prepare($, names[size], `history.replaceState(null,'',sessionStorage.getItem('twin-address')||'/');`);
      const limits = [['mobile', 600], ['tablet', 1100]].filter(([size]) => own[size]);
      const choose = limits.map(([size, px]) => `if(matchMedia('(min-width:${size === 'tablet' ? 601 : 0}px) and (max-width:${px}px)').matches)return go(${scriptJson(relativeLink(file, names[size]))});`).join('');
      await prepare(main, file, limits.length ? `(()=>{const go=(to)=>{sessionStorage.setItem('twin-address',location.pathname+location.search+location.hash);location.replace(to)};${choose}})()` : '');
    } else await write(file, entry.body);
  }
  await finish(write, root, store, pages);
}

// ---- rebuild -------------------------------------------------------------------------------------------------------

const kids = (node) => node.children.filter((c) => c.type === 'tag' || c.type === 'style' || c.type === 'script');
const shadowOf = (node) => kids(node).find((c) => c.name === 'template' && c.attribs.shadowrootmode);

export function findNode($, path_) {
  let scope = $.root()[0];
  let node = null;
  for (const part of path_.split(' >>> ')) {
    for (const piece of part.split(' > ')) {
      const [, name, k] = /^(.*?)(?::nth-of-type\((\d+)\))?$/.exec(piece);
      node = kids(scope).filter((c) => c.name === name.replace(/\\/g, '') && !(c.name === 'template' && c.attribs.shadowrootmode))[(k || 1) - 1];
      if (!node) return null;
      scope = node;
    }
    const shadow = shadowOf(node);
    scope = shadow?.children[0]?.type === 'root' ? shadow.children[0] : shadow;
  }
  return node;
}

/** Attribute differences between two trees, or null when their structure differs. */
function diffTrees(a, b, here, out) {
  const text = (n) => n.children.filter((c) => c.type === 'text').map((c) => c.data.trim()).filter(Boolean).join('\n');
  if (a.name !== b.name || text(a) !== text(b)) return null;
  const changes = {};
  for (const [k, v] of Object.entries(b.attribs || {})) if (a.attribs[k] !== v) changes[k] = v;
  for (const k of Object.keys(a.attribs || {})) if (!(k in b.attribs)) changes[k] = null;
  if (Object.keys(changes).length) out[here] = changes;
  const [x, y] = [kids(a), kids(b)];
  if (x.length !== y.length) return null;
  const counts = {};
  for (let i = 0; i < x.length; i++) {
    if (x[i].name === 'template') {
      const inner = (t) => (t.children[0]?.type === 'root' ? t.children[0] : t);
      if (!x[i].attribs.shadowrootmode) { if (cheerio.load(x[i]).html() !== cheerio.load(y[i]).html()) return null; continue; }
      const [p, q] = [kids(inner(x[i])), kids(inner(y[i]))];
      if (p.length !== q.length) return null;
      const seen = {};
      for (let j = 0; j < p.length; j++) {
        seen[p[j].name] = (seen[p[j].name] || 0) + 1;
        if (!diffTrees(p[j], q[j], `${here} >>> ${p[j].name}:nth-of-type(${seen[p[j].name]})`, out)) return null;
      }
      continue;
    }
    counts[x[i].name] = (counts[x[i].name] || 0) + 1;
    if (!diffTrees(x[i], y[i], `${here} > ${x[i].name}:nth-of-type(${counts[x[i].name]})`, out)) return null;
  }
  return out;
}

/** Widths where the page's own CSS changes layout make better limits than fixed ones. */
function breakpoints(texts) {
  const counts = new Map();
  for (const css of texts) {
    for (const [, side, n, unit] of css.matchAll(/\((max|min)-width:\s*([\d.]+)(px|r?em)\)/g)) {
      const px = Math.round(Number(n) * (unit === 'px' ? 1 : 16)) - (side === 'min' ? 1 : 0);
      counts.set(px, (counts.get(px) || 0) + 1);
    }
  }
  const pick = (lo, hi, fallback) => [...counts].filter(([px]) => px >= lo && px < hi).sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback;
  return { mobile: pick(390, 820, 600), tablet: pick(820, 1440, 1100) };
}

const motionFile = (data) => `window.TWIN_MOTION = ${scriptJson(data, 2)};\n`;
const camel = (name) => (/^(--|@)/.test(name) ? name : name.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));

/** The motion of one page as the runtime reads it. `name` labels an element, `fix` corrects addresses in values. */
function replay(motion, name, fix) {
  const ref = (id) => name(typeof id === 'string' ? id : motion.els[id].path);
  const point = (t) => (t && 'target' in t ? { ...t, target: ref(t.target) } : t);
  const styles = (s) => s && Object.fromEntries(Object.entries(s).map(([k, v]) => [k, fix(k, v)]));
  const tracks = motion.tracks.map((t) => {
    const { id, ids, type, prop, frames, waapi, keyframes, trigger, ease, error, exact, approximate, whole, ...rest } = t;
    const out = { type, els: (ids ?? [id]).map(ref), ...rest, ...(prop && (type === 'scroll' || type === 'content') ? { prop } : {}), ...(ease ? { ease } : {}) };
    if (type === 'loop') out.keyframes = (waapi ? keyframes : frames.map(({ offset, value }) => ({ offset, [prop]: value }))).map((f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k === 'offset' || k === 'easing' ? k : camel(k), v])));
    else if (type === 'content') out.frames = frames.map(([at, v]) => [at, fix(prop, v)]);
    else if (keyframes) out.keyframes = keyframes;
    if (out.style) out.style = styles(out.style);
    if (out.back) { const { error: _e, exact: _x, ...back } = out.back; out.back = back; if (back.style) out.back.style = styles(back.style); }
    if (trigger) out.trigger = trigger.on === 'view' ? { ...trigger, enter: point(trigger.enter), ...(trigger.leave ? { leave: point(trigger.leave) } : {}) } : trigger.on === 'hover' ? { on: 'hover', target: ref(trigger.target) } : trigger;
    return out;
  });
  const init = motion.init.map(({ id, style, class: classes }) => ({ el: ref(id), style: styles(style), class: classes }));
  const clicks = (motion.clicks ?? []).map(({ states, on }) => ({ states: states.map((state) => state.map((e) => ({ ...e, style: styles(e.style) }))), on: on.map(({ label, ...o }) => ({ ...o, moves: o.moves.map(({ error, exact, ...m }) => m) })) }));
  return { init, tracks, ...(clicks.length ? { clicks } : {}), ...(motion.scroller ? { scroller: ref(motion.scroller) } : {}) };
}

/** Writes the rebuild and returns what it was made of, for the React export. */
export async function buildRebuild(store, pages, root) {
  const write = writer(root);
  await mkdir(root, { recursive: true });
  const used = new Set();
  const cssTexts = [];
  const outputs = [];

  for (const page of pages) {
    const file = store.pathOf(page.finalUrl);
    const folder = `_twin/${file.replace(/\.html$/, '')}`;
    const need = (from) => (abs) => { if (store.get(abs)) used.add(store.resolve(abs)); return relativeLink(from, store.pathOf(abs)); };

    const prepare = async (snapshot, at) => {
      const $ = parseHtml(snapshot.doctype + snapshot.html);
      $('style[data-from]').each((_, el) => {
        $(el).text(rewriteCss($(el).text(), $(el).attr('data-from'), (abs) => abs));
        $(el).removeAttr('data-from');
      });
      $('link[rel~="preload"], link[rel~="modulepreload"], link[rel~="prefetch"], link[rel~="manifest"], script').remove();
      $('a[href^="javascript:" i]').attr('href', '#');
      rewriteDocument($, { base: snapshot.base, link: need(at), page: pageLinks(store, pages, at) });
      for (const [i, data] of snapshot.stills.entries()) {
        const name = `_twin/still-${hash(data)}.png`;
        await write(name, Buffer.from(data.split(',')[1], 'base64'));
        $(`[data-still][style*="twin-still:${i}\\""]`).each((_, el) => { el.attribs.style = el.attribs.style.replace(`twin-still:${i}"`, `${relativeLink(at, name)}"`); delete el.attribs['data-still']; });
      }
      for (const [i, data] of snapshot.reels.entries()) {
        const name = `_twin/film-${hash(data)}.webm`;
        await write(name, Buffer.from(data.split(',')[1], 'base64'));
        $(`[data-film="${i}"]`).attr('data-film', relativeLink(at, name));
      }
      $('style').each((_, el) => { cssTexts.push($(el).text()); });
      return $;
    };

    // Values that a script wrote hold addresses of the original site.
    const fixer = (base, at) => {
      const link = need(at);
      return (key, value) => {
        if (typeof value !== 'string') return value;
        if (key === '@html' || key === '@append') {
          const $ = parseHtml(`<!DOCTYPE html><html><head></head><body>${value}</body></html>`);
          $('a[href^="javascript:" i]').attr('href', '#');
          rewriteDocument($, { base, link, page: pageLinks(store, pages, at) });
          return $('body').html();
        }
        if (key === '@src' || key === '@srcset' || key === '@href') {
          const attribute = key.slice(1);
          const $ = parseHtml(`<${key === '@href' ? 'a' : 'img'} ${attribute}="${escapeAttr(value)}">`);
          rewriteDocument($, { base, link, page: pageLinks(store, pages, at) });
          return $(`[${attribute}]`).attr(attribute) ?? null;
        }
        return value.includes('url(') ? rewriteCss(value, base, link) : value;
      };
    };

    const docs = {};
    for (const [size, view] of Object.entries(page.views)) docs[size] = await prepare(view.snapshot, file);
    const { frames } = page.views.desktop.snapshot;
    for (const [i, frame] of frames.entries()) {
      const name = `${folder}/frame-${i}.html`;
      if (!frame) continue;
      const $ = await prepare(frame, name);
      const base = `${folder}/frame-${i}`;
      if (frame.motion) {
        const labels = new Map();
        const label = (path_) => {
          if (!labels.has(path_)) { labels.set(path_, `m${labels.size + 1}`); const node = findNode($, path_); if (node) node.attribs['data-motion'] = labels.get(path_); }
          return labels.get(path_);
        };
        await write(`${base}/motion.desktop.js`, motionFile({ size: 'desktop', ...replay(frame.motion, label, fixer(frame.base, name)) }));
      }
      seal($, name, frame.url, 'rebuild', frame.motion ? `<script src="${relativeLink(name, '_twin/runtime.js')}" data-base="${relativeLink(name, base)}" data-tablet="0" data-mobile="0"></script>` : '');
      await write(name, $.html());
    }
    for (const $ of Object.values(docs)) {
      $('[data-frame]').each((_, el) => {
        const i = Number(el.attribs['data-frame']);
        delete el.attribs['data-frame'];
        delete el.attribs.srcdoc;
        if (frames[i]) el.attribs.src = relativeLink(file, `${folder}/frame-${i}.html`); else delete el.attribs.src;
      });
    }

    // Without scripts the page has to be readable, so a reveal that hides again is written in its shown state.
    for (const [size, $] of Object.entries(docs)) {
      const motion = page.views[size].motion;
      if (!motion) continue;
      const setStyle = (id, change) => {
        const node = findNode($, motion.els[id].path);
        if (!node) return;
        const style = parseDeclarations(node.attribs.style);
        const classes = new Set((node.attribs.class || '').split(/\s+/).filter(Boolean));
        for (const [k, v] of Object.entries(change.style || {})) if (k[0] === '@') { if (k !== '@html' && v !== null) node.attribs[k.slice(1)] = v; } else if (v === null) style.delete(k); else style.set(k, v);
        for (const [k, on] of Object.entries(change.class || {})) if (on) classes.add(k); else classes.delete(k);
        if (style.size) node.attribs.style = joinDeclarations(style); else delete node.attribs.style;
        if (classes.size) node.attribs.class = [...classes].join(' ');
      };
      for (const t of motion.tracks) {
        if (t.type === 'loop' && !t.waapi) setStyle(t.id, { style: { [t.prop]: t.frames[0].value } });
        if (t.trigger?.on === 'view' && !t.trigger.once) for (const id of t.ids) setStyle(id, t.type === 'set' ? t : { style: Object.fromEntries(Object.entries(t.props).map(([k, [, to]]) => [k, to])) });
      }
    }

    const variants = {};
    const names = new Map();
    const stylesOf = ($) => $('head style, head link[rel~="stylesheet"]').toArray().map((el) => $.html(el)).join('\n');
    for (const size of ['tablet', 'mobile']) {
      const [a, b] = [docs.desktop, docs[size]];
      const attrs = {};
      const same = ['html', 'body'].every((tag) => {
        const [x, y] = [a(tag)[0], b(tag)[0]];
        if (tag === 'body') return diffTrees(x, y, 'html > body:nth-of-type(1)', attrs);
        const shallow = {};
        for (const k of new Set([...Object.keys(x.attribs), ...Object.keys(y.attribs)])) if (x.attribs[k] !== y.attribs[k]) shallow[k] = y.attribs[k] ?? null;
        if (Object.keys(shallow).length) attrs.html = shallow;
        return true;
      });
      variants[size] = { same, attrs: same ? attrs : { ...(attrs.html ? { html: attrs.html } : {}), 'html > body:nth-of-type(1)': { style: null, class: null, ...b('body')[0].attribs } } };
      if (stylesOf(a) !== stylesOf(b)) variants[size].head = stylesOf(b);
    }

    // Elements that move get a data-motion name, shared by all sizes when the structure is the same.
    const name = (path_, size) => {
      const own = size !== 'desktop' && !variants[size].same;
      const key = own ? `${size}|${path_}` : path_;
      if (!names.has(key)) {
        names.set(key, `m${names.size + 1}`);
        const node = findNode(own ? docs[size] : docs.desktop, path_);
        if (node) node.attribs['data-motion'] = names.get(key);
      }
      return names.get(key);
    };
    for (const size of ['desktop', 'tablet', 'mobile']) {
      const motion = page.views[size].motion ?? { init: [], tracks: [], els: [] };
      const data = { size, ...replay(motion, (path_) => name(path_, size), fixer(page.views[size].snapshot.base, file)) };
      if (size !== 'desktop') {
        const v = variants[size];
        data.attrs = v.attrs;
        if (v.head) data.head = v.head;
        if (!v.same) data.body = docs[size]('body').html();
      }
      variants[size === 'desktop' ? 'desktop' : size] = { ...variants[size], data };
    }
    page.variants = Object.fromEntries(['tablet', 'mobile'].map((s) => [s, variants[s].same ? 'attributes' : 'own body']));
    outputs.push({ page, file, folder, variants, docs, $: docs.desktop, data: (size, motion) => ({ size, ...replay(motion, (path_) => name(path_, size), fixer(page.views[size].snapshot.base, file)) }) });
  }

  const written = new Set();
  while (written.size < used.size) {
    for (const url of [...used]) {
      if (written.has(url)) continue;
      written.add(url);
      const entry = store.get(url);
      const file = store.pathOf(url);
      if (isCss(entry.mime)) {
        const text = decodeText(entry);
        cssTexts.push(text);
        await write(file, rewriteCss(text, entry.url, (abs) => { if (store.get(abs)) used.add(store.resolve(abs)); return relativeLink(file, store.pathOf(abs)); }));
      } else await write(file, entry.body);
    }
  }

  const limits = breakpoints(cssTexts);
  for (const { page, file, folder, variants, $ } of outputs) {
    for (const size of ['desktop', 'tablet', 'mobile']) await write(`${folder}/motion.${size}.js`, motionFile(variants[size].data));
    seal($, file, page.finalUrl, 'rebuild', `<script src="${relativeLink(file, '_twin/runtime.js')}" data-base="${relativeLink(file, folder)}" data-tablet="${limits.tablet}" data-mobile="${limits.mobile}"></script>`);
    await write(file, $.html());
  }
  await write('_twin/runtime.js', inject('runtime'));
  await finish(write, root, store, pages);
  return outputs;
}
