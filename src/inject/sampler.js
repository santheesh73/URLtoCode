// Verifier only. Reads what the browser computes on every frame and knows nothing about the recording.
(() => {
  if (window !== window.top || window.__sampler) return;
  const raf = window.requestAnimationFrame.bind(window);
  const timer = window.setTimeout.bind(window);
  const PROPS = ['opacity', 'transform', 'filter', 'clipPath', 'color', 'backgroundColor', 'position'];
  const LIMIT = 1500;
  const roots = [document];
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(init) {
    const root = attach.call(this, { ...init, mode: 'open' });
    roots.push(root);
    return root;
  };

  const watched = new Map(); // element -> { style, series }
  let total = 0;
  let stale = true;
  let sampling = false;
  let lastChange = 0;
  let calmFrames = 0;
  const loops = new Set();
  const now = () => document.timeline.currentTime ?? 0;

  function collect() {
    stale = false;
    total = 0;
    for (let i = 0; i < roots.length; i++) {
      for (const el of roots[i].querySelectorAll(i ? '*' : 'body, body *')) {
        if (/^(script|noscript|style|template|br|link|meta|source|track|option)$/.test(el.localName)) continue;
        if (el.shadowRoot && !roots.includes(el.shadowRoot)) roots.push(el.shadowRoot);
        total++;
        if (!watched.has(el) && watched.size < LIMIT) watched.set(el, { style: getComputedStyle(el), series: PROPS.map(() => ({ t: [], v: [] })) });
      }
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
        const v = style[PROPS[i]];
        const n = s.v.length;
        if (n && s.v[n - 1] === v) continue;
        if (n && s.t[n - 1] === t) { s.v[n - 1] = v; continue; }
        s.t.push(t);
        s.v.push(v);
        if (n && !loops.has(s)) { lastChange = t; calmFrames = 0; }
      }
    }
    raf(sample);
  }
  const sleep = (ms) => new Promise((r) => { timer(r, ms); });
  async function quiet(wait, cap) {
    const start = now();
    calmFrames = 0;
    await sleep(wait);
    // Counting frames as well keeps a stalled page from passing as a finished one.
    while (now() - start < cap && (now() - lastChange < wait || calmFrames < wait / 40)) await sleep(30);
  }
  const jump = (y) => window.scrollTo({ top: y, left: 0, behavior: 'instant' });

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

  window.__sampler = {
    start() {
      sampling = true;
      new MutationObserver(() => { stale = true; }).observe(document, { childList: true, subtree: true });
      raf(sample);
    },
    positions() {
      const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
      const step = Math.max(Math.round(innerHeight * 0.23), Math.ceil(max / 40));
      const down = [];
      for (let y = step; y < max; y += step) down.push(y);
      if (max) down.push(max);
      const up = [0.75, 0.5, 0.25, 0].map((f) => Math.round(max * f));
      return { down, up: max ? up : [] };
    },
    async run({ down, up }) {
      const marks = [];
      const mark = async (name, y, wait, cap) => {
        const from = now();
        if (y !== null) jump(y);
        await quiet(wait, cap);
        marks.push({ name, y: y ?? 0, from, to: now() });
      };
      await mark('load', null, 700, 6000);
      // Page scripts may start moving things long before this function is called.
      marks[0].from = 0;
      // Whatever still changes after that is a loop. Loops must not hold up the scroll script.
      // The window is shorter than the quiet time above, so a movement that has just ended is never taken for a loop.
      const recent = now() - 650;
      for (const { series } of watched.values()) for (const s of series) if (s.t.filter((t) => t > recent).length > 12) loops.add(s);
      for (const y of down) await mark(`scroll to ${y}`, y, 260, 3500);
      for (const y of up) await mark(`back to ${y}`, y, 260, 3500);
      await quiet(500, 3000);
      sampling = false;
      const elements = {};
      for (const [el, { series }] of watched) {
        if (el.isConnected) elements[pathOf(el)] = { label: label(el), series: Object.fromEntries(PROPS.map((p, i) => [p, { ...series[i], loop: loops.has(series[i]) }])) };
      }
      return { marks, elements, sampled: watched.size, total };
    },
  };
})();
