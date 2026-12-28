import { createHash } from 'node:crypto';
import path from 'node:path';

const EXT = {
  'text/html': 'html', 'application/xhtml+xml': 'html', 'text/css': 'css',
  'text/javascript': 'js', 'application/javascript': 'js', 'application/x-javascript': 'js', 'application/ecmascript': 'js',
  'application/json': 'json', 'image/svg+xml': 'svg', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/avif': 'avif', 'image/gif': 'gif', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'font/otf': 'otf', 'video/mp4': 'mp4', 'video/webm': 'webm',
  'audio/mpeg': 'mp3', 'application/wasm': 'wasm', 'text/plain': 'txt', 'text/xml': 'xml', 'application/xml': 'xml',
  'application/manifest+json': 'webmanifest',
};
const STRICT = { html: ['html', 'htm'], css: ['css'], js: ['js', 'mjs'] };

export const mimeOf = (contentType) => (contentType || '').split(';')[0].trim().toLowerCase();
export const isHtml = (m) => EXT[m] === 'html';
export const isCss = (m) => m === 'text/css';
export const isJs = (m) => EXT[m] === 'js';
export const hash = (text) => createHash('sha1').update(text).digest('hex').slice(0, 8);

export function stripHash(url) {
  const i = url.indexOf('#');
  return i < 0 ? url : url.slice(0, i);
}

function safeSegment(raw) {
  let s = raw;
  try { s = decodeURIComponent(raw); } catch { /* malformed escapes stay as they are */ }
  // eslint-disable-next-line no-control-regex
  s = s.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s;
  if (s.length > 120) s = s.slice(0, 80) + '-' + hash(raw) + path.posix.extname(s).slice(0, 12);
  return s;
}

/** Turns an absolute URL into a path that is safe on every file system. Queries are not part of it. */
export function localPath(url, mime, origin) {
  const u = new URL(url);
  const segments = u.pathname.split('/').map(safeSegment).filter(Boolean);
  if (u.pathname.endsWith('/') || !segments.length) segments.push('index');
  if (u.origin !== origin) segments.unshift('_ext', safeSegment(u.host.replace(':', '_')));
  // "_twin" holds this tool's own files.
  else if (segments[0].toLowerCase() === '_twin' || /^serve\.mjs$/i.test(segments[0])) segments[0] = '_' + segments[0];
  const want = EXT[mime];
  const name = segments.pop();
  const has = /\.([a-z0-9]{1,11})$/i.exec(name)?.[1].toLowerCase();
  const wrong = want && (!has || (STRICT[want] && !STRICT[want].includes(has)));
  return [...segments, wrong ? `${name}.${want}` : name].join('/');
}

/** Joins and refuses anything that would land outside `root`. */
export function insideRoot(root, relative) {
  const full = path.resolve(root, relative);
  if (full !== path.resolve(root) && !full.startsWith(path.resolve(root) + path.sep)) throw new Error(`Refused to write outside the output folder: ${relative}`);
  return full;
}

export function decodeText(entry) {
  const head = entry.body.subarray(0, 1024).toString('latin1');
  const label = /charset=["']?([\w-]+)/i.exec(entry.contentType || '')?.[1]
    || (isHtml(entry.mime) ? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] : isCss(entry.mime) ? /^@charset "([\w-]+)"/.exec(head)?.[1] : null)
    || 'utf-8';
  let decoder;
  try { decoder = new TextDecoder(label); } catch { decoder = new TextDecoder(); }
  return decoder.decode(entry.body);
}

/** Everything that was downloaded, keyed by absolute URL. Paths are assigned late, once the final origin is known. */
export class Store {
  entries = new Map();
  redirects = new Map();
  unfinished = new Set(); // addresses whose whole file still has to be fetched
  posts = new Map();
  #paths = new Map();
  #taken = new Map();
  #dirs = new Set();
  wanted = new Map(); // local path -> address of a file that was asked for but never captured
  origin = null;

  add(url, body, contentType) {
    const key = stripHash(url);
    if (!this.entries.has(key)) this.entries.set(key, { url: key, body, contentType, mime: mimeOf(contentType) });
  }

  addPost(url, data, body, contentType, status) {
    const key = `${url}\n${data ?? ''}`;
    if (!this.posts.has(key)) this.posts.set(key, { url, data: data ?? '', body, contentType, status });
  }

  remove(url) {
    const key = this.resolve(url);
    this.entries.delete(key);
    this.#taken.delete(this.#paths.get(key)?.toLowerCase());
    this.#paths.delete(key);
  }

  resolve(url) {
    let key = stripHash(url);
    for (let i = 0; i < 20 && !this.entries.has(key) && this.redirects.has(key); i++) key = stripHash(this.redirects.get(key));
    return key;
  }

  get(url) { return this.entries.get(this.resolve(url)); }

  /** Local path for a URL, captured or not. An uncaptured URL gets a path that will answer 404 locally. */
  pathOf(url) {
    const key = this.resolve(url);
    if (this.#paths.has(key)) return this.#paths.get(key);
    if (!this.entries.has(key)) {
      const missing = localPath(key, '', this.origin);
      this.wanted.set(missing, key);
      return missing;
    }
    let candidate = localPath(key, this.entries.get(key).mime, this.origin);
    // A folder cannot share its name with a file, so "/x.js/y" beside "/x.js" goes into "x.js_".
    const segments = candidate.split('/');
    for (let i = 1; i < segments.length; i++) while (this.#taken.has(segments.slice(0, i).join('/').toLowerCase())) segments[i - 1] += '_';
    candidate = segments.join('/');
    if (this.#conflicts(candidate)) {
      const ext = path.posix.extname(candidate);
      candidate = `${candidate.slice(0, candidate.length - ext.length)}.${hash(key)}${ext}`;
    }
    const lower = candidate.toLowerCase();
    this.#taken.set(lower, key);
    for (let dir = path.posix.dirname(lower); dir !== '.'; dir = path.posix.dirname(dir)) this.#dirs.add(dir);
    this.#paths.set(key, candidate);
    return candidate;
  }

  #conflicts(candidate) {
    const lower = candidate.toLowerCase();
    return this.#taken.has(lower) || this.#dirs.has(lower);
  }

  /** Files are given paths in capture order, so the first query-string variant keeps the plain name. */
  assign(origin) {
    this.origin = origin;
    for (const key of this.entries.keys()) this.pathOf(key);
  }
}
