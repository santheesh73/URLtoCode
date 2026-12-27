// Draws a report. Used by the web interface and by the report.html inside each output folder.
const SIZES = { desktop: 'Desktop, 1440 px', tablet: 'Tablet, 820 px', mobile: 'Mobile, 390 px' };
const BUILDS = { baseline: 'Original against itself', mirror: 'Mirror', rebuild: 'Rebuild' };

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
const show = (v) => (v === null || v === undefined ? 'not measured' : `${v.toFixed(2)}%`);
const select = (label, entries, onchange) => h('label', {}, label, h('select', { onchange }, entries.map(([value, text]) => h('option', { value }, text))));

function scores(page, problem) {
  if (!page.scores) return h('section', { class: 'block' }, h('h3', {}, 'Scores'), h('p', {}, problem ?? 'This run skipped the comparison, so there is no score.'));
  const sizes = Object.keys(SIZES);
  return h('section', { class: 'block' },
    h('h3', {}, 'Scores'),
    h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Scores' }, h('table', { class: 'scores' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Build'), sizes.map((s) => h('th', { scope: 'col' }, SIZES[s])))),
      h('tbody', {}, Object.entries(page.scores).map(([build, row]) => h('tr', { class: build === 'baseline' ? 'self' : null },
        h('th', { scope: 'row' }, BUILDS[build]),
        sizes.map((s) => h('td', {}, `${show(row[s]?.pixels)}${row[s] ? ' pixels' : ''}`, row[s] ? h('small', {}, row[s].motion === null ? 'motion not measured' : `${show(row[s].motion)} motion`) : null))))))),
    h('p', {}, page.scores.baseline
      ? 'Scores are rounded down. The first row compares two loads of the original. A copy cannot be measured more exactly than that.'
      : 'Scores are rounded down. The original was not compared with itself, so its own variation is unknown.'));
}

function comparison(page, base) {
  if (!page.scores) return null;
  const builds = Object.keys(page.scores).filter((b) => b !== 'baseline');
  const sizes = Object.keys(SIZES).filter((s) => page.scores[builds[0]][s]);
  const state = { build: builds[0], size: sizes[0], view: 'slide' };
  const under = h('img', { alt: 'Screenshot of the original page', draggable: 'false' });
  const over = h('img', { alt: '', draggable: 'false' });
  const holder = h('div', { class: 'over' }, over);
  const seam = h('div', { class: 'seam' });
  const sheet = h('div', { class: 'sheet' }, under, holder, seam);
  const range = h('input', { type: 'range', min: '0', max: '100', value: '50', 'aria-label': 'Share of the picture that shows the original' });
  const place = (v) => { range.value = v; sheet.style.setProperty('--at', `${range.value}%`); };
  range.addEventListener('input', () => place(range.value));
  const drag = (e) => { if (state.view === 'slide' && e.buttons) { const r = sheet.getBoundingClientRect(); place((e.clientX - r.left) / r.width * 100); } };
  sheet.addEventListener('pointerdown', drag);
  sheet.addEventListener('pointermove', drag);
  const split = h('div', { class: 'split' }, range, h('div', { class: 'ends' }, h('span', {}, 'Original'), h('span', {}, 'Copy')));
  const note = h('p', {});
  const update = () => {
    const path = `${base}${page.shots}/${state.size}`;
    const slide = state.view === 'slide';
    under.src = slide ? `${path}-original.png` : `${path}-${state.build}-diff.png`;
    under.alt = slide ? 'Screenshot of the original page' : 'Difference picture. Red marks pixels that differ.';
    over.src = `${path}-${state.build}.png`;
    over.alt = slide ? `Screenshot of the ${state.build}` : '';
    for (const el of [holder, seam, split]) el.hidden = !slide;
    const s = page.scores[state.build][state.size];
    note.textContent = `${s.wrongPixels.toLocaleString('en')} pixels differ. ${slide ? '' : 'They are marked red. Yellow marks edge smoothing, which is not counted.'}`;
  };
  const set = (key) => (e) => { state[key] = e.target.value; update(); };
  update();
  return h('section', { class: 'block' }, h('h3', {}, 'Original and copy'),
    h('div', { class: 'controls' }, select('Build', builds.map((b) => [b, BUILDS[b]]), set('build')), select('Screen', sizes.map((s) => [s, SIZES[s]]), set('size')), select('View', [['slide', 'Slider'], ['diff', 'Difference']], set('view'))),
    split, h('div', { class: 'stage', tabindex: '0', role: 'region', 'aria-label': 'Screenshots' }, sheet), note);
}

function curve(points) {
  if (!points) return '';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const low = Math.min(0, ...points);
  const high = Math.max(1, ...points);
  const y = (v) => 100 - (v - low) / (high - low) * 100;
  svg.setAttribute('viewBox', '0 0 150 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Easing curve');
  for (const at of [0, 1]) {
    const line = document.createElementNS(ns, 'line');
    for (const [k, v] of Object.entries({ x1: 0, x2: 150, y1: y(at), y2: y(at) })) line.setAttribute(k, v);
    svg.append(line);
  }
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', points.map((p, i) => `${i ? 'L' : 'M'}${(i / (points.length - 1) * 150).toFixed(1)} ${y(p).toFixed(1)}`).join(''));
  svg.append(path);
  return svg;
}

const FORMATS = { css: 'CSS', gsap: 'GSAP', motion: 'Motion for React' };
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* only allowed on secure pages */ }
  const box = h('textarea', { style: 'position:fixed;opacity:0' });
  box.value = text;
  document.body.append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  return done;
}
function download(name, text) {
  const link = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

function copyMenu(row, list) {
  const own = (row.animations ?? []).map((id) => list.find((a) => a.id === id)).filter(Boolean);
  if (!own.length) return row.noCode ? h('span', { class: 'change' }, `No code. ${row.noCode}`) : null;
  const status = h('span', { class: 'change', role: 'status' });
  const choices = own.flatMap((a) => [own.length > 1 ? h('strong', {}, a.target.selector) : null, ...Object.entries(FORMATS).map(([format, name]) => {
    const { code, unsupported, suggest } = a.code[format];
    if (!code) return h('span', { class: 'change' }, `${name}: ${unsupported}${suggest ? ` Use ${FORMATS[suggest]}.` : ''}`);
    return h('button', { type: 'button', onclick: async () => { status.textContent = await copyText(code) ? `${name} copied.` : 'The browser did not allow copying.'; } }, name);
  })]);
  return h('details', { class: 'copy' }, h('summary', {}, 'Copy code'), h('div', {}, choices, status));
}

function motion(page) {
  const sizes = Object.keys(page.motion);
  if (!sizes.length) return null;
  const body = h('tbody');
  const count = h('p', {});
  const change = ({ name, from, to }) => h('span', { class: 'change' }, `${name}${from !== undefined && from !== '' ? `: ${from} to ${to}` : to !== undefined ? `: ${to ?? 'unset'}` : ''}`);
  const all = h('div', { class: 'controls' });
  const fill = (size) => {
    const rows = page.motion[size];
    const animations = page.animations?.[size] ?? [];
    all.hidden = !animations.length;
    all.replaceChildren(h('span', {}, 'Download all'), ...Object.entries(FORMATS).map(([format, name]) => h('button', { type: 'button', onclick: () => { for (const [file, text] of Object.entries(page.exports[size][format].files)) download(file, text); } }, name)));
    count.textContent = rows.length ? 'Durations and easings were measured from recorded frames, or read from the page where it states them.' : 'No motion was found at this size.';
    body.replaceChildren(...rows.map((r) => h('tr', {},
      h('td', { class: 'what' }, `${r.element}${r.count > 1 ? `, ${r.count} elements` : ''}`, r.changes.slice(0, 5).map(change), r.changes.length > 5 ? h('span', { class: 'change' }, `and ${r.changes.length - 5} more`) : null),
      h('td', { class: 'trigger' }, r.trigger),
      h('td', {}, r.duration ? `${r.duration} ms` : 'instant', r.delay ? h('span', { class: 'change' }, `after ${r.delay} ms`) : null, r.stagger ? h('span', { class: 'change' }, `${r.stagger} ms stagger`) : null),
      h('td', {}, r.ease ?? '', r.alternate ? h('span', { class: 'change' }, 'back and forth') : null, r.approximate ? h('span', { class: 'change mark' }, 'approximate') : null),
      h('td', { class: 'curve' }, curve(r.curve)),
      h('td', { class: 'code' }, copyMenu(r, animations)))));
  };
  fill(sizes[0]);
  return h('section', { class: 'block' }, h('h3', {}, 'Motion in the rebuild'),
    h('div', { class: 'controls' }, select('Screen', sizes.map((s) => [s, SIZES[s]]), (e) => fill(e.target.value))), count, all,
    h('div', { class: 'motion' }, h('table', {}, h('thead', {}, h('tr', {}, ['Element', 'Trigger', 'Duration', 'Easing', 'Curve', 'Code'].map((t) => h('th', { scope: 'col' }, t)))), body)));
}

function mismatches(page) {
  if (!page.mismatches) return null;
  const rows = Object.entries(page.mismatches).filter(([b]) => b !== 'baseline').flatMap(([build, sizes]) => Object.entries(sizes).flatMap(([size, m]) => m.list.map((x) => ({ build, size, ...x }))));
  const total = Object.entries(page.mismatches).filter(([b]) => b !== 'baseline').reduce((n, [, sizes]) => n + Object.values(sizes).reduce((a, m) => a + m.total, 0), 0);
  return h('section', { class: 'block' }, h('h3', {}, 'Motion that differs'),
    h('p', {}, total ? `${total} checks failed${total > rows.length ? `. The first ${rows.length} are listed.` : '.'}` : 'Every motion check passed.'),
    rows.length ? h('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': 'Motion that differs' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Build', 'Element', 'Property', 'When', 'Original', 'Copy'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, `${r.build}, ${r.size}`), h('td', { title: r.path }, r.element), h('td', {}, r.prop), h('td', {}, r.where), h('td', {}, r.original), h('td', {}, r.copy)))))) : null);
}

function repairs(repair, index) {
  const rows = repair?.log.filter((e) => e.page === index) ?? [];
  if (!repair) return null;
  const kept = rows.filter((e) => e.kept).length;
  const score = (v) => `${v.toFixed(4)}%`;
  return h('section', { class: 'block' }, h('h3', {}, 'Repairs'),
    h('p', {}, rows.length
      ? `${kept} of ${rows.length} entries kept in ${repair.rounds} ${repair.rounds === 1 ? 'round' : 'rounds'}. The total is the mean of all pixel and motion scores of the copies. It went from ${score(repair.before)} to ${score(repair.after)}.`
      : 'The comparison found nothing on this page that a repair could change.', repair.outside ? ` ${repair.outside} failed checks concern clicks, timers, text or iframes, which a repair cannot correct.` : ''),
    rows.length ? h('div', { class: 'motion' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Round', 'Element', 'Cause', 'Action', 'Total score', 'Result'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, rows.map((e) => h('tr', {}, h('td', {}, `Round ${e.round}`), h('td', { class: 'what' }, e.element, h('span', { class: 'change' }, e.size === 'all' ? 'all sizes' : e.size)), h('td', {}, e.cause), h('td', { class: 'trigger' }, e.action), h('td', {}, e.tried ? `${score(e.before)} to ${score(e.after)}` : ''),
        h('td', {}, h('span', { class: e.kept ? 'mark' : null }, e.kept ? 'Kept' : e.tried ? 'Reverted' : 'Not tried'), e.reason ? h('span', { class: 'change' }, e.reason) : null)))))) : null);
}

function remarks(page) {
  const list = [...page.warnings, ...page.notes];
  for (const [size, c] of Object.entries(page.coverage ?? {})) {
    if (c.sampled < c.elements) list.push(`${size}: motion was checked on ${c.sampled} of ${c.elements} elements.`);
    if (c.screenshotCut) list.push(`${size}: the page is taller than 45,000 px. Only that part was compared.`);
  }
  for (const [build, hosts] of Object.entries(page.otherHosts ?? {})) if (hosts.length) list.push(`${build}: tried to contact ${hosts.join(', ')}. The request was blocked.`);
  return list.length ? h('section', { class: 'block' }, h('h3', {}, 'Notes'), h('ul', { class: 'plain' }, list.map((t) => h('li', {}, t)))) : null;
}

export function renderReport(root, report, { base = '', actions = null } = {}) {
  root.classList.add('report');
  const draw = (index) => {
    const page = report.pages[index];
    root.replaceChildren(...[
      h('header', { class: 'report-head' }, h('h2', {}, page.title || page.url), h('p', {}, h('a', { href: page.url, rel: 'noreferrer' }, page.url)),
        h('p', {}, `Copied ${new Date(report.created).toLocaleString()} in ${report.seconds} s. ${report.files} files.`), actions),
      report.pages.length > 1 ? h('div', { class: 'controls' }, (() => { const s = select('Page', report.pages.map((p, i) => [i, p.url]), (e) => draw(Number(e.target.value))); s.querySelector('select').value = index; return s; })()) : null,
      page.scores && report.problem ? h('p', { class: 'mark' }, report.problem) : null, scores(page, report.problem), comparison(page, base), motion(page), mismatches(page), repairs(report.repair, index), remarks(page),
    ].filter(Boolean));
  };
  draw(0);
}

