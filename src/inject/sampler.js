// Verifier only. Reads what the browser computes on every frame and knows nothing about the recording.
(() => {
  if (window.__sampler) return;
  const raf = window.requestAnimationFrame.bind(window);
  const timer = window.setTimeout.bind(window);
  const PROPS = ['opacity', 'transform', 'filter', 'clipPath', 'color', 'backgroundColor', 'position', 'display', 'visibility', 'text'];
  const STYLES = PROPS.length - 1;
  const LIMIT = 1500; // on every frame
  const MOST = 20000; // at rest
  const roots = [document];
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(init) {
    const root = attach.call(this, { ...init, mode: 'open' });
    roots.push(root);
    return root;
  };

  const listeners = { hover: new Set(), click: new Set() };
  const listen = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function addEventListener(type, ...rest) {
    if (this instanceof Element && this !== document.body && this !== document.documentElement) {
      if (/^(mouse|pointer)(enter|over|move)$/.test(type)) listeners.hover.add(this);
      if (/^(click|mousedown|pointerdown)$/.test(type)) listeners.click.add(this);
    }
    return listen.call(this, type, ...rest);
  };
  // Parts that a timer keeps rebuilding, such as a chat demo. What is inside comes and goes, so only the part itself is compared.
  const busy = new Set();
  const within = (el) => { for (let n = el.parentElement; n; n = n.parentElement) if (busy.has(n)) return true; return false; };
  let resting = false; // loaded, and nobody has touched the page yet
  const waits = [];
  for (const name of ['setTimeout', 'setInterval']) {
    const set = window[name];
    window[name] = function (fn, wait = 0, ...rest) {
      if (wait >= 300 && wait <= 6000) waits.push({ at: name === 'setInterval' ? Infinity : performance.now(), wait });
      return set.call(window, fn, wait, ...rest);
    };
  }

  const watched = new Map(); // element -> { style, series }
  const rested = new Map(); // the same for elements beyond the limit
  let total = 0;
  let stale = true;
  let sampling = false;
  let lastChange = 0;
  let calmFrames = 0;
  const loops = new Set();
  const timed = new Set(); // series that change by themselves from time to time
  const now = () => document.timeline.currentTime ?? 0;

  // Far outside the screen, where nobody sees what happens while the page loads.
  const far = (el) => { const r = el.getBoundingClientRect(); return r.bottom < -100 || r.top > innerHeight + 100; };
  const away = new Set();
  function collect() {
    stale = false;
    total = 0;
    for (let i = 0; i < roots.length; i++) {
      for (const el of roots[i].querySelectorAll(i ? '*' : 'body, body *')) {
        if (/^(script|noscript|style|template|br|link|meta|source|track|option)$/.test(el.localName)) continue;
        if (busy.size && within(el)) continue;
        if (el.shadowRoot && !roots.includes(el.shadowRoot)) roots.push(el.shadowRoot);
        total++;
        if (watched.has(el) || rested.has(el) || watched.size + rested.size >= MOST) continue;
        (watched.size < LIMIT ? watched : rested).set(el, { style: getComputedStyle(el), series: PROPS.map(() => ({ t: [], v: [] })) });
        if (!marks.length && far(el)) away.add(el);
      }
    }
  }
  let written = true; // some text may have changed
  const textOf = (el) => { let s = ''; for (const n of el.childNodes) if (n.nodeType === 3) s += n.data; return s.replace(/\s+/g, ' ').trim(); };
  function sampleRest() {
    const t = now();
    for (const [el, { style, series }] of rested) {
      if (el.isConnected) PROPS.forEach((p, i) => { const v = i < STYLES ? style[p] : textOf(el); if (series[i].v.at(-1) !== v) { series[i].t.push(t); series[i].v.push(v); } });
    }
  }
  function sample() {
    if (!sampling) return;
    if (stale) collect();
    const t = now();
    calmFrames++;
    for (const [el, { style, series }] of watched) {
      if (!el.isConnected) continue;
      for (let i = 0; i < PROPS.length; i++) {
        const s = series[i];
        const n = s.v.length;
        if (i === STYLES && n && !written) continue;
        const v = i < STYLES ? style[PROPS[i]] : textOf(el);
        if (n && s.v[n - 1] === v) continue;
        if (n && s.t[n - 1] === t) { s.v[n - 1] = v; continue; }
        s.t.push(t);
        s.v.push(v);
        if (n && !loops.has(s) && !timed.has(s)) { lastChange = t; calmFrames = 0; }
      }
    }
    written = false;
    raf(sample);
  }
  const sleep = (ms) => new Promise((r) => { timer(r, ms); });
  // A delayed transition has not changed anything yet, but it is on its way.
  const running = () => roots.some((r) => r.getAnimations().some((a) => a.playState === 'running' && a.timeline === document.timeline && a.effect.getComputedTiming().endTime !== Infinity && !(a.effect.target && busy.size && within(a.effect.target))));
  async function quiet(wait, cap) {
    const start = now();
    calmFrames = 0;
    await sleep(wait);
    // Counting frames as well keeps a stalled page from passing as a finished one.
    while (now() - start < cap && (now() - lastChange < wait || calmFrames < wait / 40 || running())) await sleep(30);
    return now() - start < cap;
  }
  // Some pages keep the document still and scroll one large box.
  let box = null;
  function findBox() {
    if (document.documentElement.scrollHeight > innerHeight + 50) return null;
    const size = (el) => el.clientWidth * el.clientHeight;
    return [...document.querySelectorAll('body, body *')].filter((el) => el.scrollHeight >= el.clientHeight + 100 && size(el) >= innerWidth * innerHeight / 2 && /auto|scroll/.test(getComputedStyle(el).overflowY)).sort((a, b) => size(b) - size(a))[0] ?? null;
  }
  const maxScroll = () => (box ? box.scrollHeight - box.clientHeight : Math.max(0, document.documentElement.scrollHeight - innerHeight));
  const jump = (y) => (box ?? window).scrollTo({ top: y, left: 0, behavior: 'instant' });

  const pathOf = (el) => {
    const parts = [];
    for (let n = el; n instanceof Element;) {
      const parent = n.parentNode;
      let k = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === n.localName) k++;
      parts.unshift(n === document.documentElement ? 'html' : `${n.localName}:nth-of-type(${k})`);
      if (parent instanceof ShadowRoot) { parts.unshift('>>>'); n = parent.host; } else n = parent;
    }
    return parts.join(' > ');
  };
  const label = (el) => el.localName + (el.id ? '#' + el.id : (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => '.' + c).join(''));

  const find = (path) => {
    let el = document;
    for (const piece of path.split(' > ')) {
      const [, name, k] = /^(.*?)(?::nth-of-type\((\d+)\))?$/.exec(piece);
      el = [...(el?.children ?? [])].filter((c) => c.localName === name)[(k || 1) - 1];
    }
    return el ?? null;
  };

  const marks = [];
  const mark = async (name, act, wait, cap) => {
    const from = now();
    await act?.();
    const calm = await quiet(wait, cap);
    sampleRest();
    marks.push({ name, from, to: now() });
    return calm;
  };

  window.__sampler = {
    box: () => box,
    /** What a visitor would point at or press. Chosen on the original and used for every copy. */
    targets() {
      const usable = (el) => { const r = el.getBoundingClientRect(); return r.width >= 8 && r.height >= 8 && r.width * r.height < innerWidth * innerHeight / 2 && getComputedStyle(el).visibility === 'visible' && el.getRootNode() === document; };
      const pick = (list, most) => {
        const kinds = new Map();
        return [...new Set(list)].filter((el) => {
          if (!el.isConnected || !usable(el)) return false;
          const kind = `${el.localName}.${el.getAttribute('class')}`;
          kinds.set(kind, (kinds.get(kind) || 0) + 1);
          return kinds.get(kind) <= 4;
        }).slice(0, most).map((el) => ({ path: pathOf(el), label: label(el) }));
      };
      const all = (selector) => [...document.querySelectorAll(selector)];
      const pointed = all('body *').filter((el) => getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer');
      const real = /\b(delete|remove|buy|pay|purchase|order|check ?out|subscribe|unsubscribe|log ?(in|out)|sign ?(in|out|up)|register|send|submit|donate|call|install|download|accept|share|print)\b/i;
      const press = 'button, [role="button"], [role="tab"], [aria-expanded], [aria-controls]';
      const pressed = [...all(press), ...[...listeners.click].filter((el) => !el.closest(press) && !el.querySelector(press))].filter((el) => !el.closest('a[href]') && !(el.form && el.type !== 'button') && !el.disabled
        && !/^(input|select|textarea|label|summary)$/.test(el.localName) && !real.test(`${el.textContent} ${el.getAttribute('aria-label') || ''}`));
      return { hover: pick([...listeners.hover, ...all('a, button, [role="button"], summary'), ...pointed], 30), click: pick(pressed, 16) };
    },
    async aim(path) {
      const el = find(path);
      if (!el) return null;
      const seen = el.getBoundingClientRect();
      if (seen.top < 0 || seen.bottom > innerHeight) { el.scrollIntoView({ block: 'center', behavior: 'instant' }); await quiet(200, 2000); }
      const r = el.getBoundingClientRect();
      const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
      const hit = document.elementFromPoint(x, y);
      return hit && (hit === el || el.contains(hit)) ? { x, y } : null;
    },
    /** A touch without the hover colour that phones sometimes leave behind, which differs from one visit to the next. */
    tap(path) {
      const el = find(path);
      const r = el.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerType: 'touch', pointerId: 9, isPrimary: true };
      const inner = document.elementFromPoint(at.clientX, at.clientY) ?? el;
      for (const type of ['pointerdown', 'pointerup']) inner.dispatchEvent(new PointerEvent(type, at));
      inner.click();
    },
    began: 0,
    begin() { this.began = now(); },
    async settled(name) {
      // The effect may start with a delay, so silence only counts after a while.
      const start = now();
      while (lastChange < this.began && now() - start < 450) await sleep(20);
      await quiet(200, 2500);
      sampleRest();
      marks.push({ name, from: this.began, to: now() });
    },
    missed(name) { marks.push({ name, from: now(), to: now(), missed: true }); },
    pause() { sampling = false; this.gap = [now()]; },
    resume() { this.gap.push(now()); sampling = true; written = true; raf(sample); },
    start() {
      sampling = true;
      new MutationObserver((records) => { written = true;
        for (const r of records) {
          if (r.type !== 'childList') continue;
          stale = true;
          if (resting && r.target instanceof Element && r.target !== document.body && [...r.addedNodes, ...r.removedNodes].some((n) => n.nodeType === 1)) busy.add(r.target);
        }
      }).observe(document, { childList: true, characterData: true, subtree: true });
      raf(sample);
    },
    positions() {
      box = findBox();
      const max = maxScroll();
      const step = Math.max(Math.round(innerHeight * 0.23), Math.ceil(max / 40));
      const down = [];
      for (let y = step; y < max; y += step) down.push(y);
      if (max) down.push(max);
      const up = [0.75, 0.5, 0.25, 0].map((f) => Math.round(max * f));
      return { down, up: max ? up : [] };
    },
    async run({ down, up, start, end }) {
      box = findBox();
      const calm = await mark('load', null, 700, 6000);
      // Page scripts may start moving things long before this function is called.
      marks[0].from = 0;
      for (const el of away) if (!far(el)) away.delete(el);
      // Whatever still changes after that is a loop. Loops must not hold up the scroll script.
      // The window is shorter than the quiet time above, so a movement that has just ended is never taken for a loop.
      const recent = now() - 650;
      for (const { series } of watched.values()) for (const s of series) if (s.t.filter((t) => t > recent).length > 12) loops.add(s);
      // The page has set itself an alarm, so something may happen without anyone touching the page.
      const alarm = Math.max(0, ...waits.filter((w) => w.at + w.wait > performance.now() - 500).map((w) => w.wait));
      const from = now();
      resting = true;
      // Copies are watched for as long as the original was, so that both are the same age when they are compared.
      await sleep(start ? Math.max(700, start - now()) : Math.max(calm ? 700 : 3000, alarm && alarm * 1.2 + 300));
      const moved = () => [...watched.values()].flatMap(({ series }) => series.filter((s) => !loops.has(s) && s.t.at(-1) > from));
      if (!start && (moved().length || busy.size)) await sleep(calm ? 6000 : 12000);
      resting = false;
      for (const s of moved()) timed.add(s);
      if (busy.size) for (const el of watched.keys()) if (within(el)) watched.delete(el);
      this.age = now();
      for (const y of down) await mark(`scroll to ${y}`, () => jump(y), 260, 3500);
      for (const y of up) await mark(`back to ${y}`, () => jump(y), 260, 3500);
      await quiet(500, 3000);
      // The picture shows endless movements at some point of their round. Copies wait for the same point, which the pause lets them do.
      await sleep(end ? Math.max(0, end - now()) : 1000);
      this.end = now();
    },
    result() {
      sampling = false;
      if (!marks.length) {
        // Inside a frame nobody scrolls. The whole visit is one stretch.
        marks.push({ name: 'whole visit', from: 0, to: now() });
        for (const { series } of watched.values()) for (const s of series) if (s.t.filter((t) => t > now() - 650).length > 12) loops.add(s);
      }
      const elements = {};
      for (const [el, { series }] of [...watched, ...rested]) {
        if (el.isConnected) elements[pathOf(el)] = { label: label(el), area: Math.min(1, el.offsetWidth * el.offsetHeight / (innerWidth * innerHeight)) || 0, away: away.has(el), series: Object.fromEntries(PROPS.map((p, i) => [p, { ...series[i], loop: loops.has(series[i]), timed: timed.has(series[i]) }])) };
      }
      return { age: this.age, end: this.end, marks, elements, busy: [...busy].filter((el) => el.isConnected && !within(el)).map(pathOf), gap: this.gap ?? null, sampled: watched.size + rested.size, total };
    },
  };
})();
