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
  const hoverListeners = new Set();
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
  if (window !== window.top) return;

  patch(EventTarget.prototype, 'addEventListener', (add) => function addEventListener(type, ...rest) {
    if (HOVER.test(type) && this instanceof Element && this !== document.body && this !== document.documentElement) hoverListeners.add(this);
    return add.call(this, type, ...rest);
  });

  const ids = new WeakMap();
  const els = [];
  const first = [];
  const last = [];
  const places = [];
  const events = [];
  const waapi = [];
  const native = [];
  const active = new Map(); // id -> real time of its latest change
  const moves = new Map(); // id -> scroll positions at which it changed
  const loops = new Set();
  const timers = new Set();
  let phase = 'load';
  let step = 0;
  let structure = 0;
  const now = () => document.timeline.currentTime ?? 0;
  const MAX_EVENTS = 600000;

  function place(el) {
    let node = el;
    while (node && !(node instanceof HTMLElement)) node = node.parentElement;
    if (!node) return { top: 0, h: 0, fixed: false };
    const h = node.offsetHeight;
    let top = 0;
    let fixed = false;
    for (let n = node; n; n = n.offsetParent) {
      top += n.offsetTop;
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
  function touch(id) {
    active.set(id, clock());
    if (!moves.has(id)) moves.set(id, new Set());
    moves.get(id).add(Math.round(scrollY));
  }

  const observer = new MutationObserver((records) => {
    const olds = new Map();
    for (const r of records) {
      if (r.type === 'childList') { structure = clock(); continue; }
      if (!olds.has(r.target)) olds.set(r.target, {});
      const o = olds.get(r.target);
      if (!(r.attributeName in o)) o[r.attributeName] = r.oldValue;
    }
    for (const [el, old] of olds) {
      const id = idOf(el, old);
      for (const attr of Object.keys(old)) {
        const value = el.getAttribute(attr);
        if (value === last[id][attr]) continue;
        last[id][attr] = value;
        touch(id);
        if (events.length < MAX_EVENTS) events.push([now(), scrollY, phase, step, id, attr === 'class' ? 'c' : 's', value]);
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
        t: now(), y: scrollY, phase, step, id, type: event.type === 'transitionrun' ? 'transition' : 'animation', name: event.propertyName || event.animationName,
        duration: t.duration, delay: t.delay, easing: event.type === 'transitionrun' ? t.easing : getComputedStyle(el).animationTimingFunction, iterations: String(t.iterations),
      });
    }
  };
  watch = (root) => {
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['style', 'class'] });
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
    const entry = { t: now(), y: scrollY, phase, step, id, style: effect.target.getAttribute('style'), keyframes: [], timing: {}, cancelled: null };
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
    while (clock() - start < cap) {
      const since = Math.max(latest(ignored), withStructure ? structure : 0, start);
      if (clock() - since >= wait && !running()) return true;
      await sleep(25);
    }
    return false;
  }
  const jump = (y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' });
  const maxScroll = () => Math.max(0, document.documentElement.scrollHeight - innerHeight);

  tf.load = async () => {
    phase = 'load';
    await quiet(700, 7000, true);
  };

  tf.idle = async () => {
    phase = 'idle';
    const window1 = 1200;
    const from = events.length;
    const start = clock();
    await sleep(window1);
    const counts = new Map();
    for (const e of events.slice(from)) counts.set(e[4], (counts.get(e[4]) || 0) + 1);
    for (const [id, n] of counts) {
      if (n >= 18 && start + window1 - active.get(id) < 200) loops.add(id);
      else timers.add(id);
    }
    if (loops.size) await sleep(6000 - window1);
    for (let id = 0; id < els.length; id++) places[id] = place(els[id]);
  };

  const activeSince = (time) => [...active].filter(([id, t]) => t >= time && !ignored(id)).map(([id]) => id);

  tf.down = async () => {
    phase = 'down';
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
    for (let y = scrollY; y > 0;) {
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
  tf.creep = async (ranges) => {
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
      const size = Math.max(5, Math.ceil((to - from) / 14));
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
      if (targets.length >= 80) break;
      if (!visible(el)) continue;
      const key = `${el.tagName}.${el.getAttribute('class') || ''}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (counts.get(key) <= 12) targets.push(el);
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
  tf.hoverPhase = (name, i) => { phase = name; step = i; hoverFrom = clock(); hovers[i] = idOf(targets[i]); };
  tf.hoverSettled = async () => {
    await sleep(70);
    if (activeSince(hoverFrom).length) await quiet(200, 2500);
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
    vh: innerHeight, max: maxScroll(), ready: tf.ready, events, waapi, native, first, places, loops: [...loops], timers: [...timers], hovers, truncated: events.length >= MAX_EVENTS,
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
  document.addEventListener('DOMContentLoaded', () => { tf.ready = now(); });
})();
