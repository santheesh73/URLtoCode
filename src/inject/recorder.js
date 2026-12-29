// Runs in the original page before its scripts. Logs every style change with the time of the frame it belongs to.
(() => {
  if (window.__twinframe) return;
  const raf = window.requestAnimationFrame.bind(window);
  const timer = window.setTimeout.bind(window);
  const clock = performance.now.bind(performance);
  const sleep = (ms) => new Promise((r) => timer(r, ms));
  const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => raf(r)); };
  const HOVER = /^(mouse(enter|over|move)|pointer(enter|over|move))$/;

  const dirtySheets = new WeakSet();
  const CLICK = /^(click|mousedown|pointerdown)$/;
  const hoverListeners = new Set();
  const clickListeners = new Set();
  const roots = [document];
  const tf = { dirtySheets, roots, closedRoots: new WeakSet() };
  Object.defineProperty(window, '__twinframe', { value: tf });

  const patch = (proto, name, make) => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (d) Object.defineProperty(proto, name, { ...d, value: make(d.value) });
  };
  patch(Element.prototype, 'attachShadow', (attach) => function attachShadow(init) {
    const root = attach.call(this, { ...init, mode: 'open' });
    roots.push(root);
    watch(root);
    return root;
  });
  for (const name of ['insertRule', 'deleteRule', 'replace', 'replaceSync']) {
    patch(CSSStyleSheet.prototype, name, (raw) => function (...args) { dirtySheets.add(this); return raw.apply(this, args); });
  }
  for (const Type of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    if (Type) patch(Type.prototype, 'getContext', (get) => function getContext(kind, options) { return get.call(this, kind, /webgl/i.test(kind) ? { ...options, preserveDrawingBuffer: true } : options); });
  }
  let watch = () => {};

  // How long the page's own timers wait. It tells how long to watch for a slideshow or a typed text.
  const waits = [];
  for (const name of ['setTimeout', 'setInterval']) {
    patch(window, name, (set) => function (fn, wait = 0, ...rest) {
      if (wait >= 300 && wait <= 10000) waits.push({ at: name === 'setInterval' ? Infinity : clock(), wait });
      return set.call(window, fn, wait, ...rest);
    });
  }

  patch(EventTarget.prototype, 'addEventListener', (add) => function addEventListener(type, ...rest) {
    if (this instanceof Element && this !== document.body && this !== document.documentElement) {
      if (HOVER.test(type)) hoverListeners.add(this);
      if (CLICK.test(type)) clickListeners.add(this);
    }
    return add.call(this, type, ...rest);
  });

  const ids = new WeakMap();
  const els = [];
  const first = [];
  const last = [];
  const places = [];
  const events = [];
  const content = [];
  const fresh = new WeakSet(); // nodes that a script added after the page was parsed
  const waapi = [];
  const native = [];
  const active = new Map(); // id -> real time of its latest change
  const moves = new Map(); // id -> scroll positions at which it changed
  const loops = new Set();
  const timers = new Set();
  let phase = 'load';
  let vh = innerHeight;
  let step = 0;
  let structure = 0;
  const now = () => document.timeline.currentTime ?? 0;
  const MAX_EVENTS = 600000;

  // Some pages keep the document still and scroll one large box instead.
  let scroller = null;
  function findScroller() {
    const root = document.documentElement;
    if (root.scrollHeight - innerHeight > 50) return null;
    let best = null;
    for (const el of document.querySelectorAll('body, body *')) {
      const area = el.clientWidth * el.clientHeight;
      if (el.scrollHeight - el.clientHeight < 100 || area < innerWidth * innerHeight * 0.5 || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
      if (!best || area > best.clientWidth * best.clientHeight) best = el;
    }
    return best;
  }
  const pos = () => (scroller ? scroller.scrollTop : scrollY);

  function place(el) {
    let node = el;
    while (node && !(node instanceof HTMLElement)) node = node.parentElement;
    if (!node) return { top: 0, h: 0, fixed: false };
    const h = node.offsetHeight;
    let top = 0;
    let fixed = false;
    for (let n = node; n; n = n.offsetParent) {
      top += n.offsetTop;
      if (n === scroller) break;
      const position = getComputedStyle(n).position;
      if (position === 'fixed' || position === 'sticky') fixed = true;
      if (!n.offsetParent && n.getRootNode() instanceof ShadowRoot) { top += place(n.getRootNode().host).top; break; }
    }
    return { top, h, fixed };
  }

  function idOf(el, old) {
    let id = ids.get(el);
    if (id === undefined) {
      id = els.push(el) - 1;
      ids.set(el, id);
      first[id] = { style: el.getAttribute('style'), class: el.getAttribute('class') };
      if (old) Object.assign(first[id], old);
      last[id] = { ...first[id] };
      if (phase !== 'load') places[id] = place(el);
    }
    return id;
  }
  // An IntersectionObserver states its trigger line outright, so nothing has to be guessed.
  const entries = [];
  if (window.IntersectionObserver) window.IntersectionObserver = class extends IntersectionObserver {
    constructor(callback, options) {
      super((list, self) => {
        const bottom = /^(-?[\d.]+)(px|%)$/.exec(self.rootMargin.split(' ')[2]);
        for (const e of list) {
          if (!e.isIntersecting || !bottom || scroller || (self.root && self.root !== document) || entries.length > 5000) continue;
          const at = place(e.target);
          entries.push({
            id: idOf(e.target), t: now(), top: at.top, h: at.h, vh: innerHeight, edges: self.thresholds,
            view: 1 + (bottom[2] === '%' ? bottom[1] / 100 : 0),
            offset: e.boundingClientRect.top + scrollY - at.top - (bottom[2] === 'px' ? Number(bottom[1]) : 0),
          });
        }
        return callback.call(self, list, self);
      }, options);
    }
  };
  function touch(id) {
    active.set(id, clock());
    if (!moves.has(id)) moves.set(id, new Set());
    moves.get(id).add(Math.round(pos()));
  }

  const SVG_NUMBERS = new Set('d cx cy r rx ry x y x1 y1 x2 y2 width height points transform offset fill stroke stroke-width stroke-dashoffset stroke-dasharray stroke-opacity fill-opacity opacity stop-color stop-opacity viewBox startOffset'.split(' '));
  const LIVE = /^(src|srcset|hidden|open|value|title|href|aria-[\w-]+|data-(?!motion|frame|still|film)[\w-]+)$/;

  /** Markup of some nodes without anything that could run. */
  function markup(nodes, texts) {
    const box = document.createElement('template');
    for (const n of nodes) {
      const copy = document.importNode(n, true);
      if (texts?.has(n)) copy.data = texts.get(n);
      box.content.append(copy);
    }
    for (const el of box.content.querySelectorAll('*')) {
      if (/^(script|noscript)$/.test(el.localName)) el.remove();
      else for (const { name } of [...el.attributes]) if (/^on/i.test(name)) el.removeAttribute(name);
    }
    return box.innerHTML;
  }
  function logContent(records) {
    const texts = new Map();
    const byTarget = new Map();
    for (const r of records) {
      let el = r.type === 'characterData' ? r.target.parentElement : r.target;
      if (r.type === 'characterData' && !texts.has(r.target)) texts.set(r.target, r.oldValue);
      if (!(el instanceof Element) || !el.isConnected || document.head?.contains(el) || /^(html|script|style|noscript|textarea|template)$/.test(el.localName)) continue;
      // Parts that a script built are written as a whole, from the first element that was there before.
      while (el && fresh.has(el)) el = el.parentElement;
      // While a page is still being built, only plain text counts, such as a typed headline.
      if (!el || el === document.body || (phase === 'load' && el.childElementCount)) continue;
      if (!byTarget.has(el)) byTarget.set(el, []);
      byTarget.get(el).push(r);
    }
    for (const [el, list] of byTarget) {
      const known = ids.has(el) && first[ids.get(el)].html !== undefined;
      const nodes = [...el.childNodes];
      const id = idOf(el);
      if (!known) {
        const before = [...nodes];
        for (const r of [...list].reverse()) {
          if (r.type !== 'childList' || r.target !== el) continue;
          for (const n of r.addedNodes) { const i = before.indexOf(n); if (i >= 0) before.splice(i, 1); }
          before.splice(r.previousSibling ? before.indexOf(r.previousSibling) + 1 : 0, 0, ...r.removedNodes);
        }
        first[id].html = el.childElementCount > 60 ? null : markup(before, texts);
      }
      if (first[id].html === null || content.length >= 6000) continue;
      const html = markup(nodes);
      if (html.length > 6000 || html === last[id].html) { if (html.length > 6000) first[id].html = null; continue; }
      last[id].html = html;
      touch(id);
      content.push([now(), pos(), phase, step, id, '@html', html]);
    }
  }

  const observer = new MutationObserver((records) => {
    const olds = new Map();
    const texts = [];
    for (const r of records) {
      if (r.type !== 'attributes') {
        texts.push(r);
        if (r.type === 'childList') { structure = clock(); if (phase !== 'load') for (const n of r.addedNodes) fresh.add(n); }
        continue;
      }
      if (!olds.has(r.target)) olds.set(r.target, {});
      const o = olds.get(r.target);
      if (!(r.attributeName in o)) o[r.attributeName] = r.oldValue;
    }
    if (texts.length && tf.ready !== undefined) logContent(texts);
    for (const [el, old] of olds) {
      const svg = el instanceof SVGElement;
      for (const attr of Object.keys(old)) {
        const main = attr === 'style' || attr === 'class';
        const drawn = svg && SVG_NUMBERS.has(attr);
        if (!main && !drawn && !LIVE.test(attr)) continue;
        const id = idOf(el, main ? { [attr]: old[attr] } : null);
        const value = el.getAttribute(attr);
        if (!main && !(attr in last[id])) { first[id][attr] = old[attr]; last[id][attr] = old[attr]; }
        if (value === last[id][attr]) continue;
        last[id][attr] = value;
        if (main || drawn) {
          touch(id);
          if (events.length < MAX_EVENTS) events.push([now(), pos(), phase, step, id, attr === 'class' ? 'c' : attr === 'style' ? 's' : '@' + attr, value]);
        } else if (content.length < 6000) content.push([now(), pos(), phase, step, id, '@' + attr, value]);
      }
    }
  });
  const onNative = (event) => {
    const el = event.target;
    if (!(el instanceof Element) || event.pseudoElement) return;
    const a = el.getAnimations().find((x) => (event.type === 'transitionrun' ? x.transitionProperty === event.propertyName : x.animationName === event.animationName));
    if (!a) return;
    const t = a.effect.getTiming();
    const id = idOf(el);
    if (Number.isFinite(t.iterations)) touch(id);
    if (native.length < 5000) {
      native.push({
        t: now(), y: pos(), phase, step, id, type: event.type === 'transitionrun' ? 'transition' : 'animation', name: event.propertyName || event.animationName,
        duration: t.duration, delay: t.delay, easing: event.type === 'transitionrun' ? t.easing : getComputedStyle(el).animationTimingFunction, iterations: String(t.iterations), direction: t.direction,
        frames: a.effect.getKeyframes().map(({ computedOffset, offset, easing, composite, ...props }) => ({ offset: computedOffset, easing, ...props })),
      });
    }
  };
  watch = (root) => {
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
    root.addEventListener('transitionrun', onNative, true);
    root.addEventListener('animationstart', onNative, true);
  };
  watch(document);
  for (const root of roots.slice(1)) watch(root);

  const CSS_KINDS = [window.CSSTransition, window.CSSAnimation].filter(Boolean);
  function logAnimation(a) {
    const effect = a.effect;
    if (!effect?.target || effect.pseudoElement || CSS_KINDS.some((K) => a instanceof K)) return;
    if (a.timeline !== document.timeline) return;
    const id = idOf(effect.target);
    touch(id);
    const entry = { t: now(), y: pos(), phase, step, id, style: effect.target.getAttribute('style'), keyframes: [], timing: {}, cancelled: null };
    const read = () => {
      try {
        entry.keyframes = effect.getKeyframes().map(({ computedOffset, offset, easing, composite, ...props }) => ({ offset: computedOffset, easing, ...props }));
        const t = effect.getTiming();
        entry.timing = { duration: t.duration, delay: t.delay, easing: t.easing, iterations: t.iterations === Infinity ? 'Infinity' : t.iterations, direction: t.direction, fill: t.fill, rate: a.playbackRate };
      } catch { /* the effect was detached */ }
    };
    read();
    // Libraries often adjust the timing right after creating the animation.
    queueMicrotask(read);
    raf(() => raf(() => {
      read();
      if (a.playState === 'idle') entry.cancelled ??= entry.t;
      // A start time in the future is a delay in disguise.
      if (typeof a.startTime === 'number' && a.startTime > entry.t) entry.begin = a.startTime;
    }));
    waapi.push(entry);
    a.addEventListener('cancel', () => { entry.cancelled ??= now(); });
  }
  const created = new WeakSet();
  patch(Element.prototype, 'animate', (animate) => function (...args) {
    const a = animate.apply(this, args);
    created.add(a);
    logAnimation(a);
    return a;
  });
  // Some libraries build the animation themselves and start it by setting startTime, without calling play().
  const NativeAnimation = window.Animation;
  window.Animation = new Proxy(NativeAnimation, {
    construct(Target, args, NewTarget) {
      const a = Reflect.construct(Target, args, NewTarget === window.Animation ? Target : NewTarget);
      created.add(a);
      logAnimation(a);
      return a;
    },
  });
  patch(NativeAnimation.prototype, 'play', (play) => function () {
    const restart = this.playState === 'idle' || this.playState === 'finished';
    const result = play.call(this);
    if (restart || !created.has(this)) { created.add(this); logAnimation(this); }
    return result;
  });

  const allAnimations = () => [...new Set(roots.flatMap((r) => r.getAnimations()))];
  const running = () => allAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline
    && a.effect.getComputedTiming().endTime !== Infinity && !loops.has(ids.get(a.effect.target)));
  const ignored = (id) => loops.has(id) || timers.has(id);
  const latest = (skip) => {
    let t = 0;
    for (const [id, time] of active) if (time > t && !skip(id)) t = time;
    return t;
  };
  async function quiet(wait, cap, withStructure = false) {
    const start = clock();
    let moving = start;
    while (clock() - start < cap) {
      // The wait counts from the end of an animation, because its library may still have to store the result.
      if (running()) moving = clock();
      const since = Math.max(latest(ignored), withStructure ? structure : 0, moving);
      if (clock() - since >= wait) return true;
      await sleep(25);
    }
    return false;
  }
  const jump = (y) => (scroller ?? window).scrollTo({ top: y, left: 0, behavior: 'instant' });
  const maxScroll = () => (scroller ? scroller.scrollHeight - scroller.clientHeight : Math.max(0, document.documentElement.scrollHeight - innerHeight));

  tf.load = async () => {
    phase = 'load';
    await quiet(700, 7000, true);
    scroller = findScroller();
  };

  /** Films canvases that are being drawn to, because their scripts are not part of the rebuild. */
  const films = new Map();
  tf.films = films;
  async function film(ms) {
    const read = (c) => { try { return c.toDataURL('image/webp', 0.2); } catch { return null; } };
    const list = roots.flatMap((r) => [...r.querySelectorAll('canvas')]).filter((c) => c.width * c.height > 1000 && c.width * c.height < 9e6 && c.getClientRects().length).slice(0, 4);
    const before = list.map(read);
    await sleep(400);
    await Promise.all(list.map(async (c, i) => {
      if (before[i] === null || before[i] === read(c) || !window.MediaRecorder) return;
      try {
        const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8'].find((t) => MediaRecorder.isTypeSupported(t));
        const recorder = new MediaRecorder(c.captureStream(30), { mimeType: type, videoBitsPerSecond: 5e6 });
        const parts = [];
        recorder.ondataavailable = (e) => parts.push(e.data);
        const ended = new Promise((resolve) => { recorder.onstop = resolve; });
        recorder.start();
        await sleep(ms);
        recorder.stop();
        await ended;
        const reader = new FileReader();
        await new Promise((resolve) => { reader.onload = resolve; reader.readAsDataURL(new Blob(parts, { type: 'video/webm' })); });
        films.set(c, reader.result);
      } catch { /* the still remains */ }
    }));
  }

  tf.idle = async () => {
    phase = 'idle';
    const window1 = 1200;
    const from = events.length;
    const talk = content.length;
    const start = clock();
    const filming = film(5000);
    await sleep(window1);
    const counts = new Map();
    for (const e of events.slice(from)) counts.set(e[4], (counts.get(e[4]) || 0) + 1);
    for (const [id, n] of counts) if (n >= 18 && start + window1 - active.get(id) < 200) loops.add(id);
    const rest = () => window1 - (clock() - start);
    // A timer that fired lately will probably fire again, for example the next slide.
    const waiting = Math.max(0, ...waits.filter((w) => w.at + w.wait > start - 500).map((w) => w.wait));
    if (waiting) await sleep(Math.max(0, Math.min(waiting * 1.3, 11000) + rest()));
    const changing = () => new Set([...events.slice(from).filter((e) => !loops.has(e[4])), ...content.slice(talk)].map((e) => Math.round(e[0] / 100))).size;
    if (changing() >= 2 || (waiting && changing())) await sleep(Math.max(0, 18000 + rest()));
    if (loops.size) await sleep(Math.max(0, 6000 + rest()));
    for (const e of [...events.slice(from), ...content.slice(talk)]) if (!loops.has(e[4])) timers.add(e[4]);
    tf.end = now();
    await filming;
    for (let id = 0; id < els.length; id++) places[id] = place(els[id]);
  };
  /** Watches longer when a loop has not repeated yet. */
  tf.extend = async (ms) => { await sleep(ms); tf.end = now(); };
  tf.pause = () => { phase = 'rest'; };

  const activeSince = (time) => [...active].filter(([id, t]) => t >= time && !ignored(id)).map(([id]) => id);

  tf.down = async () => {
    phase = 'down';
    vh = innerHeight; // a phone changes it when wide content makes it zoom out
    const initial = maxScroll();
    const stepSize = Math.min(120, Math.max(40, Math.round(initial / 60)));
    const move = Math.max(10, Math.ceil(initial / 1500));
    const limit = Math.min(Math.max(initial * 2, initial + 5000), 60000);
    const deadline = clock() + 180000;
    let y = 0;
    while (y < Math.min(maxScroll(), limit) && clock() < deadline) {
      step++;
      const end = Math.min(y + stepSize, maxScroll(), limit);
      while (y < end) {
        const before = clock();
        y = Math.min(y + move, end);
        jump(y);
        await frames(2);
        // Scroll-coupled elements change on every move. Only something that starts by itself is worth a stop.
        if (activeSince(before).some((id) => moves.get(id).size < 4)) await quiet(300, 3500);
      }
      const landed = clock();
      await sleep(130);
      // Scrubbed values have already settled here. Only what is still changing needs more time.
      if (activeSince(landed + 50).length || running()) await quiet(300, 3500);
    }
  };

  tf.up = async () => {
    phase = 'up';
    const stepSize = Math.max(200, Math.round(maxScroll() / 14));
    for (let y = pos(); y > 0;) {
      step++;
      const began = clock();
      y = Math.max(0, y - stepSize);
      jump(y);
      await sleep(150);
      if (activeSince(began).length || running()) await quiet(300, 3500);
    }
  };

  /** Finds the first pixel at which a repeatable on/off change happens. */
  tf.bisect = async (list) => {
    phase = 'probe';
    const out = [];
    for (const { id, attr, name, from, to } of list) {
      const el = els[id];
      const read = () => (attr === 'class' ? el.classList.contains(name) : el.style.getPropertyValue(name));
      let lo = from;
      let hi = to;
      jump(lo); await sleep(130);
      const before = read();
      jump(hi); await sleep(130);
      if (read() === before) { out.push(null); continue; }
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        jump(lo); await frames(3);
        jump(mid); await sleep(130);
        if (read() === before) lo = mid; else hi = mid;
      }
      out.push(hi);
    }
    return out;
  };

  /** On a fresh page: creeps through each range to see where one-shot changes fire. */
  tf.creep = async (ranges, finest = 5) => {
    phase = 'probe';
    const found = {};
    for (const { paths, from, to } of ranges) {
      const list = paths.map((path) => [path, tf.find(path)]).filter(([, el]) => el);
      const changed = (el) => active.get(ids.get(el)) || 0;
      const waiting = new Map(list);
      jump(from);
      await sleep(250);
      const began = clock();
      for (const [path, el] of waiting) if (began - changed(el) < 200) waiting.delete(path);
      const size = finest < 5 ? finest : Math.max(finest, Math.ceil((to - from) / 14));
      for (let lo = from; lo < to && waiting.size;) {
        const y = Math.min(to, lo + size);
        const mark = clock();
        jump(y);
        await sleep(140);
        for (const [path, el] of waiting) if (changed(el) >= mark) { found[path] = { lo, hi: y }; waiting.delete(path); }
        lo = y;
      }
    }
    return found;
  };

  let targets = [];
  tf.hoverTargets = () => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width >= 8 && r.height >= 8 && r.width * r.height < innerWidth * innerHeight * 0.8 && getComputedStyle(el).visibility !== 'hidden'; };
    const list = [...hoverListeners].filter((el) => el.isConnected);
    const likely = 'a, button, [role="button"], summary, [class*="card" i], [class*="tile" i], [class*="item" i], [class*="btn" i]';
    for (const root of roots) list.push(...root.querySelectorAll(likely));
    const counts = new Map();
    targets = [];
    for (const el of new Set(list)) {
      if (targets.length >= 200) break;
      if (!visible(el)) continue;
      const key = `${el.tagName}.${el.getAttribute('class') || ''}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (counts.get(key) <= 40) targets.push(el);
    }
    return targets.length;
  };
  tf.aim = async (i) => {
    phase = 'aim';
    const el = targets[i];
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(80);
    await quiet(120, 1500);
    const r = el.getBoundingClientRect();
    const spots = [[0.5, 0.5], [0.2, 0.3], [0.8, 0.7]].map(([a, b]) => [r.left + r.width * a, r.top + r.height * b]);
    const spot = spots.find(([x, y]) => {
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot && hit !== el) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
      return hit && (el === hit || el.contains(hit));
    });
    return spot ? { x: spot[0], y: spot[1] } : null;
  };
  let hoverFrom = 0;
  const hovers = {};
  // The exact time of each hover and click, from which delays are counted.
  const inputs = {};
  for (const type of ['pointermove', 'click']) window.addEventListener(type, () => { inputs[`${phase}|${step}`] ??= now(); }, true);
  let patience = 80;
  tf.hoverPhase = (name, i) => { phase = name; step = i; hoverFrom = clock(); hovers[i] = idOf(targets[i]); };
  tf.hoverSettled = async () => {
    await sleep(70);
    // An effect may start with a delay. Waiting for that everywhere would take too long.
    if (!activeSince(hoverFrom).length && patience > 0) { patience--; await sleep(300); }
    if (activeSince(hoverFrom).length) await quiet(200, 2500);
  };

  // ---- clicks ---------------------------------------------------------------------------------------------------------
  let plain = null; // the page before any click
  const attrsOf = (el) => new Map([...el.attributes].filter((a) => !/^(on|data-(motion|frame|still|film)$)/i.test(a.name)).map((a) => [a.name, a.value]));
  /** Everything that differs from the untouched page: "path|@attribute", "path|html" or "path|append". */
  function difference(a, b, path, out) {
    if (/^(script|noscript|style|iframe)$/.test(a.localName)) return;
    const [x, y] = [attrsOf(a), attrsOf(b)];
    for (const name of new Set([...x.keys(), ...y.keys()])) if (x.get(name) !== y.get(name) && !(/^(class|style)$/.test(name) && !x.get(name) && !y.get(name))) out.set(`${path}|@${name}`, [x.get(name) ?? null, y.get(name) ?? null]);
    const [p, q] = [[...a.children], [...b.children]];
    const text = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data.trim()).join('|');
    const shared = p.every((c, i) => q[i]?.localName === c.localName);
    const append = shared && q.length > p.length;
    if (!append && (p.length !== q.length || !shared || text(a) !== text(b))) { out.set(`${path}|html`, [markup(a.childNodes), markup(b.childNodes)]); return; }
    if (append) out.set(`${path}|append`, ['', markup(q.slice(p.length))]);
    const counts = {};
    p.forEach((c, i) => {
      counts[c.localName] = (counts[c.localName] || 0) + 1;
      difference(c, q[i], `${path} > ${CSS.escape(c.localName)}:nth-of-type(${counts[c.localName]})`, out);
    });
  }
  const state = () => { const out = new Map(); difference(plain, document.body, 'html > body:nth-of-type(1)', out); return out; };
  // Words that start something real. These are never pressed.
  const RISKY = /\b(delete|remove|buy|pay|purchase|order now|place order|check ?out|subscribe|unsubscribe|log ?(in|out)|sign ?(in|out|up)|register|send|submit|donate|call|install|download|accept|share|print)\b/i;
  const pressable = 'button, [role="button"], [role="tab"], [role="switch"], [role="menuitem"], [aria-expanded], [aria-controls], [aria-haspopup], a[href^="#"], a:not([href])';
  function controls() {
    const seen = (el) => { const r = el.getBoundingClientRect(); return r.width >= 8 && r.height >= 8 && r.width * r.height < innerWidth * innerHeight * 0.5 && getComputedStyle(el).visibility === 'visible'; };
    const list = new Set([...document.querySelectorAll(pressable), ...[...clickListeners].filter((el) => el.isConnected && !el.closest(pressable) && !el.querySelector(pressable))]);
    return [...list].filter((el) => {
      const link = el.closest('a[href]');
      const words = `${el.textContent} ${el.getAttribute('aria-label') || ''} ${el.title || ''}`.slice(0, 200);
      return seen(el) && !el.disabled && !(link && !/^#/.test(link.getAttribute('href'))) && !(el.form && el.type !== 'button') && !/^(input|select|textarea|summary|option|label)$/.test(el.localName)
        && !RISKY.test(words) && el.getRootNode() === document;
    });
  }
  const tried = new Set();
  tf.clickStart = async (busy) => {
    for (const path of busy) { const el = tf.find(path); if (el) timers.add(idOf(el)); }
    phase = 'rest';
    // Everything that scrolling reveals has to be out before the first click, or it would look like its effect.
    for (let y = 0; y < maxScroll() && y < 60000; y += innerHeight / 3) { jump(y); await sleep(60); }
    jump(maxScroll());
    await sleep(300);
    await quiet(300, 3000);
    jump(0);
    await sleep(200);
    await quiet(500, 4000, true);
    plain = document.body.cloneNode(true);
  };
  tf.clickTargets = () => {
    const kinds = new Map();
    const out = [];
    for (const el of controls()) {
      const path = tf.pathOf(el);
      const kind = `${el.tagName}.${el.getAttribute('class') || ''}`;
      kinds.set(kind, (kinds.get(kind) || 0) + 1);
      if (!tried.has(path) && kinds.get(kind) <= 16) out.push({ path, label: label(el) });
    }
    return out;
  };
  tf.clickAim = async (path) => {
    const el = tf.find(path);
    tried.add(path);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) { el.scrollIntoView({ block: 'center', behavior: 'instant' }); await sleep(150); await quiet(150, 1500); }
    const b = el.getBoundingClientRect();
    const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
    const hit = document.elementFromPoint(x, y);
    return hit && (hit === el || el.contains(hit)) ? { x, y } : null;
  };
  let beforeClick = null;
  tf.clickBefore = async (n) => {
    // Whatever changes without a click belongs to a timer.
    await quiet(150, 1200);
    const a = state();
    await sleep(120);
    beforeClick = state();
    for (const [k, [, v]] of beforeClick) if (a.get(k)?.[1] !== v) beforeClick.set(k, [null, undefined]);
    phase = 'click';
    step = n;
    return true;
  };
  tf.clickAfter = async () => {
    await sleep(120);
    await quiet(330, 3000, true);
    phase = 'aim';
    const after = state();
    const change = {};
    for (const key of new Set([...beforeClick.keys(), ...after.keys()])) {
      const base = (after.get(key) ?? beforeClick.get(key))[0];
      const was = beforeClick.has(key) ? beforeClick.get(key)[1] : base;
      const is = after.has(key) ? after.get(key)[1] : base;
      if (was === undefined || was === is || ignored(ids.get(tf.find(key.split('|')[0])))) continue;
      if ((is?.length ?? 0) + (was?.length ?? 0) < 60000) change[key] = [was, is];
    }
    return { change, y: pos() };
  };

  tf.rest = async () => {
    phase = 'rest';
    jump(0);
    await sleep(200);
    await quiet(700, 5000, true);
  };

  tf.pathOf = (el) => {
    const parts = [];
    for (let n = el; n instanceof Element;) {
      const parent = n.parentNode;
      let k = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === n.localName) k++;
      parts.unshift(n === document.documentElement ? 'html' : `${CSS.escape(n.localName)}:nth-of-type(${k})`);
      if (parent instanceof ShadowRoot) { parts.unshift('>>>'); n = parent.host; } else n = parent;
    }
    return parts.join(' > ').replace(/ > >>> > /g, ' >>> ');
  };
  tf.find = (path) => {
    let scope = document;
    let el = null;
    for (const part of path.split(' >>> ')) {
      for (const piece of part.split(' > ')) {
        const [, name, k] = /^(.*?)(?::nth-of-type\((\d+)\))?$/.exec(piece);
        el = [...(scope?.children || [])].filter((c) => CSS.escape(c.localName) === name)[(k || 1) - 1];
        if (!el) return null;
        scope = el;
      }
      scope = el.shadowRoot;
    }
    return el;
  };

  const label = (el) => {
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => '.' + c).join('');
    return el.localName + (el.id ? '#' + el.id : cls);
  };
  // The value an inline property covers up.
  const underneath = (el, names) => {
    const out = {};
    for (const name of names) {
      const value = el.style.getPropertyValue(name);
      const priority = el.style.getPropertyPriority(name);
      if (value) el.style.removeProperty(name);
      out[name] = getComputedStyle(el).getPropertyValue(name);
      if (value) el.style.setProperty(name, value, priority);
    }
    return out;
  };

  tf.log = () => ({
    vh, screen: (document.scrollingElement ?? document.documentElement).clientHeight, scroller: scroller && tf.pathOf(scroller), content, max: maxScroll(), ready: tf.ready, end: tf.end, events, waapi, native, first, places, loops: [...loops], timers: [...timers], hovers, inputs, entries, truncated: events.length >= MAX_EVENTS,
  });
  tf.describe = (names) => {
    observer.disconnect();
    return els.map((el, id) => {
      if (!el.isConnected) return null;
      const chain = [];
      for (let a = el.parentElement, i = 0; a && a !== document.body && i < 4; a = a.parentElement, i++) chain.push({ path: tf.pathOf(a), label: label(a), ...place(a) });
      const inFixed = place(el).fixed;
      return {
        path: tf.pathOf(el), label: label(el), place: { ...place(el), fixed: inFixed }, parents: chain,
        base: names[id] ? underneath(el, names[id]) : {}, style: el.getAttribute('style') || '', class: el.getAttribute('class') || '',
      };
    });
  };
  document.addEventListener('DOMContentLoaded', () => { observer.takeRecords(); tf.ready = now(); });
})();
