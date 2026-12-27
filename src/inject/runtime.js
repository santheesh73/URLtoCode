// Replays the motion listed in motion.<size>.js. Edit that file to change durations, easings and triggers.
(() => {
  const script = document.currentScript;
  const root = document.documentElement;
  const { base, tablet, mobile } = script.dataset;
  // innerWidth reports the overflowed content width on phones, so media queries decide.
  const isMobile = matchMedia(`(max-width: ${mobile}px)`);
  const isTablet = matchMedia(`(max-width: ${tablet}px)`);
  const current = () => (isMobile.matches ? 'mobile' : isTablet.matches ? 'tablet' : 'desktop');
  const size = current();
  // Printing and screenshots change the width for a moment. Only a size that lasts is a new layout.
  let resized;
  for (const query of [isMobile, isTablet]) query.addEventListener('change', () => { clearTimeout(resized); resized = setTimeout(() => { if (current() !== size) location.reload(); }, 300); });
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const curtain = document.createElement('style');
  curtain.textContent = ':root{opacity:0!important}*,*::before,*::after{transition:none!important}';
  document.head.append(curtain);
  document.write(`<script src="${base}/motion.${size}.js"><\/script>`);

  const roots = [document];
  function find(path) {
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
  }

  function applyVariant({ attrs, head, body }) {
    if (head) {
      for (const el of document.head.querySelectorAll('style, link[rel~="stylesheet"]')) if (el !== curtain) el.remove();
      document.head.insertAdjacentHTML('beforeend', head);
    }
    if (body) {
      if (document.body.setHTMLUnsafe) document.body.setHTMLUnsafe(body);
      else document.body.innerHTML = body;
    }
    for (const [path, changes] of Object.entries(attrs || {})) {
      const el = find(path);
      if (el) for (const [name, value] of Object.entries(changes)) if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
    }
  }

  const byId = new Map();
  function index() {
    for (let i = 0; i < roots.length; i++) {
      for (const el of roots[i].querySelectorAll('*')) {
        if (el.dataset?.motion ?? el.getAttribute('data-motion')) byId.set(el.getAttribute('data-motion'), el);
        if (el.shadowRoot) roots.push(el.shadowRoot);
      }
    }
  }

  /** Names that start with "@" are attributes. "@html" is the content, "@append" what a script added at the end. */
  const added = new WeakMap();
  const read = (el, name) => (name[0] === '@' ? el.getAttribute(name.slice(1)) ?? '' : getComputedStyle(el).getPropertyValue(name));
  const put = (el, name, value) => {
    if (name === '@html') el.innerHTML = value ?? '';
    else if (name === '@append') {
      for (const node of added.get(el) || []) node.remove();
      const box = document.createElement('template');
      box.innerHTML = value ?? '';
      added.set(el, [...box.content.childNodes]);
      el.append(box.content);
    } else if (name[0] === '@') { if (value === null) el.removeAttribute(name.slice(1)); else el.setAttribute(name.slice(1), value); } else if (value === null) el.style.removeProperty(name); else el.style.setProperty(name, value);
  };
  function apply(el, { style = {}, class: classes = {} }) {
    for (const [name, value] of Object.entries(style)) put(el, name, value);
    for (const [name, on] of Object.entries(classes)) el.classList.toggle(name, on);
  }
  // Changes a style without starting the element's own CSS transitions.
  function quietly(el, change) {
    const kept = [el.style.getPropertyValue('transition'), el.style.getPropertyPriority('transition')];
    el.style.setProperty('transition', 'none', 'important');
    change();
    void getComputedStyle(el).opacity;
    el.style.setProperty('transition', ...kept);
    if (!kept[0]) el.style.removeProperty('transition');
  }

  const NUMBERS = /(?<![\w#-])[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
  function mix(a, b, p) {
    if (p <= 0 || a === b) return a;
    if (p >= 1) return b;
    const to = b.match(NUMBERS) || [];
    let i = 0;
    return a.replace(NUMBERS, (n) => { const v = Number(n); return String(Number((v + (Number(to[i++] ?? n) - v) * p).toFixed(4))); });
  }

  const byScript = (name) => /^(--|@)/.test(name); // the browser cannot animate these by itself
  function between(frames, name, p) {
    const list = frames.filter((f) => name in f);
    const i = Math.max(1, list.findIndex((f, k) => (f.offset ?? k / (list.length - 1)) >= p));
    const [a, b] = [list[i - 1], list[i] ?? list[i - 1]];
    const [from, to] = [a.offset ?? 0, b.offset ?? 1];
    return mix(a[name], b[name], (p - from) / (to - from || 1));
  }
  function repeat(fn, delay, every) {
    const start = performance.now() + delay;
    const next = () => { fn(); if (every) setTimeout(next, every - ((performance.now() - start + every / 2) % every) + every / 2); };
    setTimeout(next, delay);
  }

  const playing = new Map(); // element -> property -> animation
  function play(el, spec, delay = 0) {
    const names = Object.keys(spec.props);
    const mine = playing.get(el) || new Map();
    playing.set(el, mine);
    const from = {};
    for (const n of names) from[n] = mine.has(n) ? read(el, n) : spec.props[n][0];
    let frames = spec.keyframes || [from, Object.fromEntries(names.map((n) => [n, spec.props[n][1]]))];
    if (spec.keyframes && names.some((n) => mine.has(n))) frames = [{ ...frames[0], ...from }, ...frames.slice(1)];
    const custom = names.filter(byScript);
    const camel = (n) => (n === 'offset' || n === 'easing' ? n : n.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
    const animation = el.animate(
      frames.map((f) => Object.fromEntries(Object.entries(f).filter(([n]) => !byScript(n)).map(([n, v]) => [camel(n), v]))),
      { duration: spec.duration, delay, easing: spec.easing, fill: 'forwards', iterations: spec.iterations || 1, direction: spec.direction || 'normal' },
    );
    for (const n of names) { const old = mine.get(n); mine.set(n, animation); if (old && ![...mine.values()].includes(old)) old.cancel(); }
    const step = () => {
      if (animation.playState !== 'running') return;
      const p = animation.effect.getComputedTiming().progress;
      if (p !== null) for (const n of custom) put(el, n, between(frames, n, p));
      requestAnimationFrame(step);
    };
    if (custom.length) step();
    animation.onfinish = () => {
      quietly(el, () => {
        for (const n of names) if (mine.get(n) === animation) { put(el, n, spec.props[n][1]); mine.delete(n); }
        animation.cancel();
      });
    };
  }

  // The offset chain ignores transforms, so an element that is waiting off-place is still measured correctly.
  function place(el) {
    let node = el;
    while (node && !(node instanceof HTMLElement)) node = node.parentElement;
    let top = 0;
    for (let n = node; n; n = n.offsetParent) {
      top += n.offsetTop;
      if (!n.offsetParent && n.getRootNode() instanceof ShadowRoot) { top += place(n.getRootNode().host).top; break; }
    }
    return { top, height: node ? node.offsetHeight : 0 };
  }
  // Some pages scroll one large box instead of the document.
  let box = null;
  const pos = () => (box ? box.scrollTop : scrollY);
  const maxScroll = () => (box ? box.scrollHeight - box.clientHeight : Math.max(0, root.scrollHeight - innerHeight));
  function threshold(t) {
    if (!t) return Infinity;
    if ('y' in t) return t.y;
    const el = byId.get(t.target);
    if (!el) return 0;
    const { top, height } = place(el);
    return Math.min(top + t.edge * height + t.offset - t.view * (t.steady ? document.scrollingElement.clientHeight : innerHeight), maxScroll());
  }

  function run({ tracks }) {
    const views = [];
    const linked = [];
    const steps = [];
    const each = (track, fn) => track.els.forEach((id, i) => { const el = byId.get(id); if (el) fn(el, i * (track.stagger || 0)); });

    for (const track of tracks) {
      if (track.type === 'loop') {
        const el = byId.get(track.els[0]);
        const { alternate, duration, easing } = track;
        if (!el) continue;
        const custom = Object.keys(track.keyframes[0]).filter(byScript);
        const loop = el.animate(custom.length ? [] : track.keyframes, { duration, easing, iterations: Infinity, direction: alternate ? 'alternate' : 'normal', delay: track.at });
        const step = () => {
          const p = loop.effect.getComputedTiming().progress;
          if (p !== null) for (const n of custom) put(el, n, between(track.keyframes, n, p));
          requestAnimationFrame(step);
        };
        if (custom.length) step();
        continue;
      }
      if (track.type === 'scroll') { linked.push({ ...track, el: byId.get(track.els[0]), at: pos() }); continue; }
      if (track.type === 'steps') { steps.push({ ...track, el: byId.get(track.els[0]), now: 0 }); continue; }
      const enter = track.type === 'content'
        ? () => each(track, (el) => { for (const [at, value] of track.frames) setTimeout(put, at, el, track.prop, value); })
        : track.type === 'set'
        ? () => each(track, (el) => (track.delay ? setTimeout(apply, track.delay, el, track) : apply(el, track)))
        : () => each(track, (el, wait) => play(el, track, track.delay + wait));
      const leave = track.back && (track.type !== 'tween' ? () => each(track, (el) => apply(el, track.back)) : () => each(track, (el) => play(el, track.back, track.back.delay)));
      const { trigger } = track;
      if (track.every) {
        const [once, delay] = track.type === 'content' ? [enter, 0] : [() => each(track, (el, wait) => (track.type === 'set' ? apply(el, track) : play(el, track, wait))), track.delay];
        repeat(once, delay, track.every);
      } else if (trigger.on === 'load') enter();
      else if (trigger.on === 'hover') {
        const target = byId.get(trigger.target);
        target?.addEventListener('pointerenter', enter);
        if (leave) target?.addEventListener('pointerleave', leave);
      } else views.push({ trigger, enter, leave, inside: false });
    }

    let height = innerHeight;
    const measure = () => { height = innerHeight; for (const v of views) { v.from = threshold(v.trigger.enter); v.to = threshold(v.trigger.leave); } };
    const write = (track, y) => {
      const { points, el, prop } = track;
      let i = points.findIndex(([at]) => at > y);
      if (i < 0) i = points.length;
      const [a, b] = [points[i - 1], points[i]];
      put(el, prop, !a ? b[1] : !b ? a[1] : mix(a[1], b[1], (y - a[0]) / (b[0] - a[0])));
    };
    // Smoothed scrubbing: the element follows the scroll position with a delay.
    const follow = (track) => {
      const from = track.at;
      const target = pos();
      const began = performance.now();
      const turn = (track.turn = (track.turn || 0) + 1);
      const tick = () => {
        if (track.turn !== turn) return;
        const p = Math.min(1, (performance.now() - began) / track.lag);
        track.at = from + (target - from) * (p === 1 ? 1 : 1 - 2 ** (-10 * p));
        write(track, track.at);
        if (p < 1) requestAnimationFrame(tick);
      };
      tick();
    };
    const update = () => {
      // A phone zooms out a little while wide content is in view, without telling anyone.
      if (innerHeight !== height) measure();
      const y = pos() + 0.5;
      for (const s of steps) {
        if (!s.el) continue;
        let i = s.points.length - 1;
        while (i > 0 && s.points[i][0] > y) i--;
        if (i !== s.now) { s.now = i; apply(s.el, s.points[i][1]); }
      }
      for (const v of [...views]) {
        const inside = y >= v.from && y < v.to;
        if (inside === v.inside) continue;
        v.inside = inside;
        if (inside) v.enter(); else v.leave?.();
        if (v.trigger.once) views.splice(views.indexOf(v), 1);
      }
      for (const t of linked) if (t.el) { if (t.lag) follow(t); else write(t, pos()); }
    };
    measure();
    if (pos() > 0) update();
    else { const keep = linked.splice(0); update(); linked.push(...keep); }
    (box ?? window).addEventListener('scroll', update, { passive: true });
    const again = () => { measure(); update(); };
    addEventListener('resize', again);
    addEventListener('load', again);
    new ResizeObserver(measure).observe(document.body);
  }

  /** Menus, tabs and sliders: every click leads from one recorded state to another. */
  function interact(groups) {
    for (const group of groups) group.now = 0;
    document.addEventListener('click', (event) => {
      for (const group of groups) {
        const hit = group.on.filter((o) => find(o.target)?.contains(event.target));
        const step = hit.find((o) => o.from === group.now) ?? hit.at(-1);
        if (!step) continue;
        if (event.target.closest('a')?.getAttribute('href') === '#') event.preventDefault();
        group.now = step.to;
        const moving = new Map();
        for (const move of calm ? [] : step.moves) {
          const el = find(move.el);
          if (!el) continue;
          play(el, move, move.delay);
          moving.set(el, [...(moving.get(el) || []), ...Object.keys(move.props)]);
        }
        for (const { el: path, style, class: classes } of group.states[step.to]) {
          const el = find(path);
          if (!el) continue;
          // What a movement brings about by itself is left to it.
          const rest = Object.entries(style).filter(([n, v]) => !moving.get(el)?.includes(n) && !(n === '@append' && v === '' && !added.has(el)) && !(n[0] === '@' && n !== '@append' && (n === '@html' ? el.innerHTML : el.getAttribute(n.slice(1))) === v));
          apply(el, { style: Object.fromEntries(rest), class: classes });
        }
      }
    });
  }

  /** A canvas that was animated by a script shows a short film of itself. */
  function project() {
    for (const canvas of document.querySelectorAll('canvas[data-film]')) {
      const film = document.createElement('video');
      Object.assign(film, { src: canvas.dataset.film, muted: true, loop: true, playsInline: true });
      const pen = canvas.getContext('2d');
      const draw = () => {
        if (film.readyState > 1) {
          canvas.style.backgroundImage = 'none';
          pen.clearRect(0, 0, canvas.width, canvas.height);
          pen.drawImage(film, 0, 0, canvas.width, canvas.height);
        }
        requestAnimationFrame(draw);
      };
      film.play().then(draw, () => {});
    }
  }

  async function ready() {
    const data = window.TWIN_MOTION || { init: [], tracks: [] };
    applyVariant(data);
    await Promise.all([...document.querySelectorAll('link[rel~="stylesheet"]')].filter((l) => !l.sheet).map((l) => new Promise((r) => { l.onload = r; l.onerror = r; })));
    index();
    box = byId.get(data.scroller) ?? null;
    if (!calm) for (const { el: id, ...state } of data.init) { const el = byId.get(id); if (el) quietly(el, () => apply(el, state)); }
    void root.offsetHeight;
    curtain.remove();
    void root.offsetHeight;
    if (!calm) { run(data); project(); }
    if (data.clicks) interact(data.clicks);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
})();
