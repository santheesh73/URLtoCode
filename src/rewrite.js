import path from 'node:path';
import * as cheerio from 'cheerio';
import { UserError } from './net.js';

const SKIP = /^\s*(data:|blob:|about:|javascript:|mailto:|tel:|sms:|#|$)/i;

/** Parses a page. Browsers stop nesting at 512 levels, so anything far deeper is an attack on the parser. */
export function parseHtml(html) {
  const $ = cheerio.load(html, { scriptingEnabled: true });
  const stack = [[$.root()[0], 0]];
  while (stack.length) {
    const [node, depth] = stack.pop();
    if (depth > 1500) throw new UserError('The page is nested too deeply to be copied.');
    for (const child of node.children) if (child.children?.length) stack.push([child, depth + 1]);
  }
  return $;
}

export function absolute(ref, base) {
  if (SKIP.test(ref)) return null;
  try {
    const u = new URL(ref.trim(), base);
    return /^https?:$/.test(u.protocol) ? u.href : null;
  } catch { return null; }
}

/** Relative link between two paths of the output folder, percent-encoded. */
export function relativeLink(fromFile, toFile) {
  const link = path.posix.relative(path.posix.dirname(fromFile), toFile) || path.posix.basename(toFile);
  const encoded = link.split('/').map(encodeURIComponent).join('/');
  return encoded.startsWith('.') ? encoded : './' + encoded;
}

const hashOf = (ref) => { const i = ref.indexOf('#'); return i < 0 ? '' : ref.slice(i); };

/** `link(absoluteUrl)` returns the replacement, or null to leave the reference alone. */
export function rewriteCss(css, base, link) {
  const swap = (ref) => {
    const abs = absolute(ref, base);
    const to = abs && link(abs);
    return to ? to + hashOf(ref) : null;
  };
  const unescape = (s) => s.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex, ch) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch));
  const pattern = /\/\*[\s\S]*?\*\/|url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|((?:[^\s"'()\\]|\\.)*))\s*\)|(@import\s+)(?:"([^"]*)"|'([^']*)')|((?:-webkit-)?image-set\()((?:[^()]|\([^()]*\))*)\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gi;
  return css.replace(pattern, (all, dq, sq, raw, imp, idq, isq, set, setBody) => {
    if (imp) {
      const to = swap(idq ?? isq);
      return to ? `${imp}"${to}"` : all;
    }
    if (set) {
      return `${set}${setBody.replace(/url\([^)]*\)|"([^"]*)"|'([^']*)'/g, (m, a, b) => {
        if (a === undefined && b === undefined) return rewriteCss(m, base, link);
        // type("image/webp") is a string too, but it is not a URL.
        const to = /^[\w.+-]+\/[\w.+-]+$/.test(a ?? b) && !/\.\w+$/.test(a ?? b) ? null : swap(a ?? b);
        return to ? `"${to}"` : m;
      })})`;
    }
    const ref = dq ?? sq ?? raw;
    if (ref === undefined) return all;
    const to = swap(unescape(ref));
    return to ? `url("${to}")` : all;
  });
}

export function cssRefs(css, base) {
  const refs = [];
  rewriteCss(css, base, (abs) => { refs.push(abs); return null; });
  return refs;
}

export function parseSrcset(value) {
  const out = [];
  let rest = value;
  while ((rest = rest.replace(/^[\s,]+/, ''))) {
    let url = /^\S+/.exec(rest)[0];
    rest = rest.slice(url.length);
    let descriptor = '';
    if (/,+$/.test(url)) url = url.replace(/,+$/, '');
    else {
      descriptor = /^[^,(]*(?:\([^)]*\)[^,(]*)*/.exec(rest)[0];
      rest = rest.slice(descriptor.length);
    }
    out.push({ url, descriptor: descriptor.trim() });
  }
  return out;
}

export function rewriteSrcset(value, base, link) {
  return parseSrcset(value).map(({ url, descriptor }) => {
    const abs = absolute(url, base);
    return `${(abs && link(abs)) || url}${descriptor ? ' ' + descriptor : ''}`;
  }).join(', ');
}

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])((?:\.{0,2}\/|https?:\/\/)[^"'\n]+)\2/g;

/** Module specifiers cannot be intercepted at run time, so they are changed in the source. */
export function rewriteModule(source, base, link) {
  return source.replace(SPECIFIER, (all, lead, quote, spec) => {
    const abs = absolute(spec, base);
    const to = abs && link(abs, spec);
    return to ? `${lead}${quote}${to}${quote}` : all;
  });
}

export function moduleRefs(source, base) {
  const refs = [];
  rewriteModule(source, base, (abs) => { refs.push(abs); return null; });
  return refs;
}

const URL_ATTRS = {
  img: ['src'], source: ['src'], script: ['src'], iframe: ['src'], frame: ['src'], embed: ['src'], audio: ['src'], track: ['src'],
  video: ['src', 'poster'], input: ['src'], object: ['data'], body: ['background'], table: ['background'], td: ['background'],
  image: ['href', 'xlink:href'], use: ['href', 'xlink:href'], feimage: ['href', 'xlink:href'], link: ['href'],
};
const LOADING_REL = /\b(stylesheet|icon|preload|modulepreload|prefetch|manifest|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)\b/i;

/** Calls `visit` for each element attribute that makes the browser load something. */
export function eachResource($, visit) {
  $('*').each((_, el) => {
    const tag = el.name.toLowerCase();
    if (tag === 'link' && !LOADING_REL.test(el.attribs.rel || '')) return;
    for (const attr of URL_ATTRS[tag] || []) if (el.attribs[attr] !== undefined) visit(el, attr, 'url');
    if (el.attribs.srcset !== undefined && (tag === 'img' || tag === 'source')) visit(el, 'srcset', 'srcset');
    if (el.attribs.imagesrcset !== undefined) visit(el, 'imagesrcset', 'srcset');
    if (el.attribs.style !== undefined) visit(el, 'style', 'css');
  });
}

/** Points a parsed document at local files and removes what would contact other hosts. */
export function rewriteDocument($, { base, link, page }) {
  eachResource($, (el, attr, kind) => {
    const value = el.attribs[attr];
    if (kind === 'srcset') el.attribs[attr] = rewriteSrcset(value, base, link);
    else if (kind === 'css') el.attribs[attr] = rewriteCss(value, base, link);
    else {
      const abs = absolute(value, base);
      const to = abs && link(abs);
      if (to) el.attribs[attr] = to + hashOf(value);
    }
  });
  $('style').each((_, el) => { $(el).text(rewriteCss($(el).text(), base, link)); });
  $('a[href], area[href]').each((_, el) => {
    const href = el.attribs.href;
    const abs = absolute(href, base);
    if (abs) el.attribs.href = page(abs) ?? abs;
    delete el.attribs.ping;
  });
  $('form').each((_, el) => { delete el.attribs.action; });
  $('[formaction]').removeAttr('formaction');
  $('base, link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="prerender"], script[type="speculationrules"]').remove();
  $('meta[http-equiv]').each((_, el) => {
    if (/^(content-security-policy(-report-only)?|refresh|x-frame-options)$/i.test(el.attribs['http-equiv'])) $(el).remove();
  });
  $('[integrity]').removeAttr('integrity');
  $('[nonce]').removeAttr('nonce');
}

export function rewriteImportMap(text, base, link) {
  let map;
  try { map = JSON.parse(text); } catch { return text; }
  const fix = (table) => Object.fromEntries(Object.entries(table).map(([key, value]) => {
    const abs = typeof value === 'string' && absolute(value, base);
    // A trailing slash marks a prefix mapping, which must stay a folder.
    const to = abs && link(abs);
    return [key, to ? to + (value.endsWith('/') && !to.endsWith('/') ? '/' : '') : value];
  }));
  if (map.imports) map.imports = fix(map.imports);
  if (map.scopes) {
    map.scopes = Object.fromEntries(Object.entries(map.scopes).map(([scope, table]) => {
      const abs = absolute(scope, base);
      return [(abs && link(abs)) || scope, fix(table)];
    }));
  }
  delete map.integrity;
  return JSON.stringify(map, null, 2);
}
