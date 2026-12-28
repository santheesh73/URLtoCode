// Mirror build: sends every network call the page makes to the captured files.
(() => {
  const { origin, base: declaredBase, root, urls, posts } = window.__TWIN__;
  delete window.__TWIN__;
  const here = location.origin;
  const rootUrl = new URL(root, location.href).href;
  const byPath = new Map();
  for (const [url, file] of Object.entries(urls)) {
    const plain = url.split('?')[0];
    if (!byPath.has(plain)) byPath.set(plain, file);
  }
  // Some pages choose their file host by their own address, so a copy asks its own server for files of another host.
  const elsewhere = new Map(); // path -> file, or null where several hosts have that path
  for (const [plain, file] of byPath) {
    const { origin: host, pathname } = new URL(plain);
    if (host !== origin && pathname !== '/') elsewhere.set(pathname, elsewhere.has(pathname) ? null : file);
  }
  const local = (file) => rootUrl + file.split('/').map(encodeURIComponent).join('/');

  // The address this URL had on the original site.
  function originalUrl(ref) {
    const base = declaredBase || origin + location.pathname + location.search;
    const url = new URL(String(ref), base);
    return url.origin === here ? new URL(url.pathname + url.search + url.hash, origin) : url;
  }
  function map(ref) {
    if (ref === null || ref === undefined) return ref;
    const text = String(ref);
    if (/^\s*(data:|blob:|about:|javascript:|#|$)/i.test(text)) return ref;
    let url;
    try { url = originalUrl(text); } catch { return ref; }
    if (!/^https?:$/.test(url.protocol)) return ref;
    const hash = url.hash;
    url.hash = '';
    if (url.origin === origin && /^\/(_ext|_twin)\//.test(url.pathname)) return text;
    const file = urls[url.href] || byPath.get(url.href.split('?')[0]);
    if (file) return local(file) + hash;
    const moved = url.origin === origin && elsewhere.get(url.pathname);
    if (moved) return local(moved) + hash;
    if (url.origin === origin) return here + url.pathname + url.search + hash;
    return local('_ext/' + url.host.replace(':', '_') + url.pathname) + hash;
  }
  const mapCss = (css) => String(css).replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (all, q, ref) => {
    const to = map(ref);
    return to === ref ? all : `url("${to}")`;
  });
  const mapSrcset = (value) => String(value).split(/,\s+/).map((part) => part.trim().replace(/^\S+/, (u) => map(u))).join(', ');
  const LOADS = { SCRIPT: 1, IMG: 1, LINK: 1, SOURCE: 1, VIDEO: 1, AUDIO: 1, IFRAME: 1, EMBED: 1, TRACK: 1, INPUT: 1, image: 1, use: 1 };
  function mapAttr(el, name, value) {
    const n = name.toLowerCase();
    if (n === 'style') return /url\(/i.test(value) ? mapCss(value) : value;
    if (!LOADS[el.nodeName]) return value;
    if (n === 'srcset' || n === 'imagesrcset') return mapSrcset(value);
    if (n === 'src' || n === 'href' || n === 'xlink:href' || n === 'poster') return map(value);
    return value;
  }

  const wrap = (proto, name, make) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (d && typeof d.value === 'function') Object.defineProperty(proto, name, { ...d, value: make(d.value) });
  };
  const wrapSetter = (proto, name, convert) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, name);
    if (d && d.set) Object.defineProperty(proto, name, { ...d, set(v) { d.set.call(this, convert.call(this, v)); } });
  };

  const LOCAL_ONLY = new Set(['integrity', 'nonce']);
  wrap(Element.prototype, 'setAttribute', (set) => function setAttribute(name, value) {
    if (LOCAL_ONLY.has(String(name).toLowerCase())) return undefined;
    return set.call(this, name, mapAttr(this, String(name), value));
  });
  wrap(Element.prototype, 'setAttributeNS', (set) => function setAttributeNS(ns, name, value) {
    return set.call(this, ns, name, mapAttr(this, String(name), value));
  });
  for (const [type, names] of [['HTMLImageElement', ['src']], ['HTMLScriptElement', ['src']], ['HTMLLinkElement', ['href']], ['HTMLMediaElement', ['src']],
    ['HTMLSourceElement', ['src']], ['HTMLVideoElement', ['poster']], ['HTMLIFrameElement', ['src']], ['HTMLEmbedElement', ['src']], ['HTMLTrackElement', ['src']], ['HTMLInputElement', ['src']]]) {
    for (const name of names) wrapSetter(window[type]?.prototype, name, map);
  }
  for (const type of ['HTMLImageElement', 'HTMLSourceElement']) wrapSetter(window[type].prototype, 'srcset', mapSrcset);
  for (const type of ['HTMLScriptElement', 'HTMLLinkElement']) wrapSetter(window[type].prototype, 'integrity', () => '');

  // Markup strings are parsed in an inert document, so nothing loads before it is mapped.
  function mapHtml(html) {
    if (typeof html !== 'string' || !/(src|href|poster|url\()/i.test(html)) return html;
    const box = document.createElement('template');
    rawInner.call(box, html);
    let changed = false;
    for (const el of box.content.querySelectorAll('[src],[srcset],[href],[poster],[style]')) {
      for (const { name, value } of [...el.attributes]) {
        const to = mapAttr(el, name, value);
        if (to !== value) { rawSet.call(el, name, to); changed = true; }
      }
    }
    return changed ? box.innerHTML : html;
  }
  const rawInner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML').set;
  const rawSet = Object.getPrototypeOf(document.createElement('i')) && Element.prototype.setAttribute;
  wrapSetter(Element.prototype, 'innerHTML', mapHtml);
  wrapSetter(Element.prototype, 'outerHTML', mapHtml);
  wrapSetter(ShadowRoot.prototype, 'innerHTML', mapHtml);
  wrap(Element.prototype, 'insertAdjacentHTML', (insert) => function insertAdjacentHTML(where, html) { return insert.call(this, where, mapHtml(html)); });
  for (const name of ['write', 'writeln']) {
    wrap(Document.prototype, name, (write) => function (...parts) {
      return write.call(this, parts.join('').replace(/(?:https?:)?\/\/[^\s"'<>()]+/g, (u) => (urls[originalUrl(u).href] ? map(u) : u)));
    });
  }

  wrap(CSSStyleSheet.prototype, 'insertRule', (insert) => function insertRule(rule, index) { return insert.call(this, mapCss(rule), index); });
  wrap(CSSStyleSheet.prototype, 'replaceSync', (replace) => function replaceSync(css) { return replace.call(this, mapCss(css)); });
  wrap(CSSStyleSheet.prototype, 'replace', (replace) => function (css) { return replace.call(this, mapCss(css)); });
  wrap(CSSStyleDeclaration.prototype, 'setProperty', (set) => function setProperty(name, value, priority = '') {
    return set.call(this, name, typeof value === 'string' && value.includes('url(') ? mapCss(value) : value, priority);
  });
  for (const name of ['cssText', 'background', 'backgroundImage', 'maskImage', 'borderImage', 'listStyleImage', 'cursor']) {
    wrapSetter(CSSStyleDeclaration.prototype, name, (v) => (typeof v === 'string' && v.includes('url(') ? mapCss(v) : v));
  }

  const postKeys = new Map();
  for (const post of posts) {
    postKeys.set(post.url + '\n' + post.data, post);
    if (!postKeys.has(post.url)) postKeys.set(post.url, post);
  }
  const bodyText = (body) => (body === null || body === undefined ? '' : typeof body === 'string' || body instanceof URLSearchParams ? String(body) : null);
  function findPost(ref, body) {
    const url = originalUrl(ref).href;
    const text = bodyText(body);
    return (text !== null && postKeys.get(url + '\n' + text)) || postKeys.get(url);
  }

  const rawFetch = window.fetch;
  window.fetch = async function fetch(input, init = {}) {
    const request = input instanceof Request ? input : null;
    const method = (init.method || request?.method || 'GET').toUpperCase();
    const ref = request ? request.url : input;
    if (method === 'GET' || method === 'HEAD') return rawFetch(map(ref), { method, signal: init.signal ?? undefined });
    const post = findPost(ref, init.body ?? (request ? await request.clone().text() : ''));
    if (!post) throw new TypeError('Failed to fetch');
    const file = await rawFetch(local(post.file));
    return new Response(await file.arrayBuffer(), { status: post.status, headers: { 'content-type': post.type } });
  };

  const calls = new WeakMap();
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    calls.set(this, { method: String(method).toUpperCase(), url, rest });
    return open.call(this, 'GET', map(url), ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const call = calls.get(this);
    if (call && call.method !== 'GET' && call.method !== 'HEAD') {
      const post = findPost(call.url, body);
      open.call(this, 'GET', post ? local(post.file) : local('_twin/not-captured'), ...call.rest);
    }
    return send.call(this);
  };
  navigator.sendBeacon = () => true;

  for (const name of ['Worker', 'SharedWorker', 'Audio']) {
    const Native = window[name];
    if (Native) window[name] = new Proxy(Native, { construct: (T, [url, ...rest], N) => Reflect.construct(T, url === undefined ? [] : [map(url), ...rest], N) });
  }
  if (window.FontFace) {
    window.FontFace = new Proxy(window.FontFace, { construct: (T, [family, source, ...rest], N) => Reflect.construct(T, [family, typeof source === 'string' ? mapCss(source) : source, ...rest], N) });
  }
})();
