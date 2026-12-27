import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { easingFunction, easings } from './easing.js';
import { FORMATS, animationCode, exportAll } from './export.js';
import { motionModel, publicAnimation } from './model.js';
import { tokenFiles } from './tokens.js';
import { align } from './values.js';

/** Percent with two decimals, always rounded down, so an imperfect result can never read as 100. */
export const percent = (share) => (share === null || share === undefined ? null : Math.floor(share * 10000 + 1e-7) / 100);

/** 33 points of an easing curve, for drawing. */
function curve({ easing, ease, keyframes, props, frames }) {
  const xs = Array.from({ length: 33 }, (_, i) => i / 32);
  const between = (stops) => xs.map((x) => {
    const k = Math.max(1, stops.findIndex(([at]) => at >= x));
    const [a, b] = [stops[k - 1], stops[k]];
    return b ? a[1] + (b[1] - a[1]) * ((x - a[0]) / (b[0] - a[0] || 1)) : a[1];
  });
  let points = null;
  const list = frames?.length > 2 ? frames.map((f) => [f.offset, f.value]) : null;
  const [name] = Object.keys(props ?? {});
  const sampled = list ?? (keyframes && name ? keyframes.filter((f) => name in f).map((f) => [f.offset, f[name]]) : null);
  if (sampled?.length > 2) {
    const aligned = align(name ?? 'transform', sampled.map(([, v]) => v)) ?? align('x', sampled.map(([, v]) => v));
    if (!aligned) return null;
    const range = aligned.rows[0].map((_, c) => { const v = aligned.rows.map((r) => r[c]); return [Math.min(...v), Math.max(...v)]; });
    const c = range.reduce((best, [lo, hi], i) => (hi - lo > range[best][1] - range[best][0] ? i : best), 0);
    const [lo, hi] = range[c];
    points = between(aligned.rows.map((r, i) => [sampled[i][0], (r[c] - lo) / (hi - lo || 1)]));
  } else {
    const fn = easingFunction(easing) ?? easings[ease]?.fn;
    if (fn) points = xs.map(fn);
  }
  return points?.map((p) => Number(p.toFixed(3))) ?? null;
}

function describeTrigger(track, els) {
  const name = (id) => (typeof id === 'string' ? 'container' : els[id].label);
  const point = (t, own) => {
    if ('y' in t) return `page scrolled ${t.y} px`;
    const who = own === t.target ? 'element' : name(t.target);
    if (t.edge === 1 && t.view === 0) return `${who} has left the top`;
    const height = `${Math.round(t.view * 1000) / 10}% of the screen`;
    if (t.edge) return `${Math.round(t.edge * 100)}% of ${who} is above ${t.view === 1 ? 'the bottom edge' : height}`;
    return `${who} top${t.offset ? ` + ${t.offset} px` : ''} reaches ${height}`;
  };
  const { trigger } = track;
  if (track.type === 'loop') return 'always running';
  if (track.every) return `every ${track.every} ms`;
  if (track.type === 'scroll') return `scroll ${Math.round(track.points[0][0])} to ${Math.round(track.points.at(-1)[0])} px${track.lag ? `, smoothed over ${track.lag} ms` : ''}`;
  if (track.type === 'steps') return `scroll ${track.points.slice(1).map(([y]) => y).join(', ')} px`;
  if (trigger.on === 'load') return 'page load';
  if (trigger.on === 'hover') return `hover on ${name(trigger.target)}`;
  return `${point(trigger.enter, track.ids[0])}${trigger.leave ? `, until ${point(trigger.leave, track.ids[0])}` : ''}${trigger.once ? '' : ', reverses'}`;
}

/** Which animations of the model a row stands for, or why it has no code. */
function codeOf(sources, { of, why }) {
  const animations = [...new Set(sources.map((s) => of.get(s)).filter(Boolean))];
  return { animations, noCode: animations.length ? null : sources.map((s) => why.get(s)).find(Boolean) ?? 'This cannot be written as code.' };
}

function motionRows(motion, model) {
  const rows = motion.tracks.map((t) => {
    const ids = t.ids ?? [t.id];
    const labels = [...new Set(ids.map((id) => motion.els[id].label))];
    const changes = t.props ? Object.entries(t.props).map(([name, [from, to]]) => ({ name, from, to }))
      : t.type === 'scroll' ? [{ name: t.prop, from: t.points[0][1], to: t.points.at(-1)[1] }]
        : t.type === 'loop' ? [{ name: t.prop, from: (t.frames ?? t.keyframes)[0].value ?? '', to: (t.frames ?? t.keyframes).at(-1).value ?? '' }]
          : t.type === 'steps' ? [...new Set(t.points.flatMap(([, s]) => [...Object.keys(s.style), ...Object.keys(s.class).map((c) => '.' + c)]))].map((name) => ({ name }))
            : t.type === 'content' ? [{ name: t.prop === '@html' ? 'text' : t.prop, to: `${t.frames.length} steps` }]
              : [...Object.entries(t.style ?? {}).map(([name, to]) => ({ name, to })), ...Object.entries(t.class ?? {}).map(([c, on]) => ({ name: '.' + c, to: on ? 'added' : 'removed' }))];
    return {
      kind: t.type, element: labels.join(', '), count: ids.length, trigger: describeTrigger(t, motion.els), changes,
      duration: t.duration ?? null, delay: t.delay ?? 0, stagger: t.stagger ?? null, ease: t.ease ?? (t.type === 'scroll' ? 'follows scroll' : null), css: t.easing ?? null,
      curve: t.duration ? curve(t) : null, error: t.error ?? null, exact: Boolean(t.exact || t.waapi), approximate: Boolean(t.approximate || t.ease === 'sampled'), alternate: Boolean(t.alternate), ...codeOf([t], model),
    };
  });
  for (const { states, on } of motion.clicks ?? []) {
    const moves = on.flatMap((o) => o.moves);
    rows.push({
      kind: 'click', element: [...new Set(on.map((o) => o.label))].join(', '), count: new Set(on.map((o) => o.target)).size, trigger: `click, ${states.length} states`, changes: [], duration: moves[0]?.duration ?? null, delay: 0, stagger: null,
      ease: moves[0]?.ease ?? null, css: moves[0]?.easing ?? null, curve: moves[0] ? curve(moves[0]) : null, error: moves[0]?.error ?? null, exact: false, approximate: false, alternate: false,
      animations: [], noCode: 'What a click does depends on the state of the page. Take it from the rebuild.',
    });
  }
  for (const n of motion.native) {
    const sources = motion.events.filter((e) => motion.els[e.id].label === n.label && ['type', 'duration', 'delay', 'easing'].every((k) => e[k] === n[k]));
    rows.push({
      kind: n.type, element: n.label, count: n.elements, trigger: n.type === 'transition' ? 'CSS transition' : 'CSS animation', changes: n.names.map((name) => ({ name })), duration: n.duration, delay: n.delay, stagger: null,
      ease: n.easing.startsWith('linear(') ? 'linear() from page' : n.easing, css: n.easing, curve: curve({ easing: n.easing }), error: null, exact: true, approximate: false, alternate: false, ...codeOf(sources, model),
    });
  }
  return rows;
}

export function scoreTable(report) {
  const lines = [];
  const cell = (v) => (v === null || v === undefined ? 'n/a' : v.toFixed(2) + '%').padStart(9);
  for (const page of report.pages) {
    if (report.pages.length > 1) lines.push('', page.url);
    if (!page.scores) { lines.push(report.problem ?? 'Not verified: --no-verify was used, so there is no score.'); continue; }
    lines.push(`${'build'.padEnd(22)}${['desktop', 'tablet', 'mobile'].map((v) => v.padStart(20)).join('')}`);
    lines.push(`${''.padEnd(22)}${'   pixels   motion'.padStart(20).repeat(3)}`);
    for (const [build, sizes] of Object.entries(page.scores)) {
      lines.push(`${(build === 'baseline' ? 'original vs. itself' : build).padEnd(22)}${['desktop', 'tablet', 'mobile'].map((v) => `  ${cell(sizes[v]?.pixels)}${cell(sizes[v]?.motion)}`).join('')}`);
    }
  }
  if (report.problem && report.pages.some((p) => p.scores)) lines.push('', report.problem);
  return lines.join('\n');
}

/** A repair moves the total by little, so its log has four digits. Rounded down like every score. */
const fine = (score) => (score === null ? null : Math.floor(score * 1e6 + 1e-6) / 1e4);
const eachModel = (sizes, fn) => Object.fromEntries(Object.entries(sizes).map(([size, { animations }]) => [size, fn(animations)]));
const asset = (name) => readFileSync(new URL(`./ui/${name}`, import.meta.url), 'utf8');

/** Writes the exported code of every page and screen size into the folder "export". */
async function writeExports(dir, pages, models, formats) {
  for (const [i, sizes] of models.entries()) {
    for (const [size, { animations }] of Object.entries(sizes)) {
      const folder = path.join(dir, 'export', ...(i ? [`page-${i + 1}`] : []), size);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'motion.json'), JSON.stringify({ page: pages[i].finalUrl, size, animations: animations.map(publicAnimation) }, null, 1));
      for (const format of formats) for (const [name, text] of Object.entries(exportAll(animations, format).files)) await writeFile(path.join(folder, name), text);
    }
  }
}

export async function buildReport({ dir, input, store, pages, builds, checks, problem, repairs = null, tokens = null, react = null, options, seconds }) {
  const models = pages.map((page) => Object.fromEntries(Object.entries(page.views).filter(([, v]) => v.motion).map(([size, v]) => [size, motionModel(v, size)])));
  const report = {
    tool: 'TwinFrame', url: input, created: new Date().toISOString(), seconds, problem, builds, files: store.entries.size,
    repair: repairs && { ...repairs, log: repairs.log.map((e) => ({ ...e, before: fine(e.before), after: fine(e.after) })), before: fine(repairs.before), after: fine(repairs.after) },
    tokens: tokens && { ...tokens, easings: tokens.easings.map((t) => ({ ...t, curve: curve({ easing: t.value }) })), files: tokenFiles(tokens) },
    react,
    options: { mode: options.mode, pages: options.pages, fast: options.fast, verify: options.verify, baseline: options.baseline },
    pages: pages.map((page, i) => {
      const check = checks?.[i];
      const kinds = check ? ['baseline', ...builds].filter((k) => check[k]) : [];
      const each = (fn) => Object.fromEntries(kinds.map((k) => [k, Object.fromEntries(Object.entries(check[k]).map(([v, r]) => [v, fn(r)]))]));
      return {
        url: page.finalUrl, title: page.title, path: store.pathOf(page.finalUrl), shots: `shots/${i}`,
        scores: check ? each((r) => ({ pixels: percent(r.pixels.score), motion: r.motion ? percent(r.motion.score) : null, wrongPixels: r.pixels.wrong, heights: r.pixels.heights, checks: r.motion?.summary ?? null })) : null,
        mismatches: check ? each((r) => ({ total: r.motion?.mismatches.length ?? 0, list: r.motion?.mismatches.slice(0, 300) ?? [] })) : null,
        coverage: check ? Object.fromEntries(Object.entries(check[builds[0]]).map(([v, r]) => [v, { sampled: r.motion?.sampled ?? 0, elements: r.motion?.elements ?? 0, screenshotCut: r.cut }])) : null,
        otherHosts: check?.foreign ?? null,
        motion: Object.fromEntries(Object.entries(page.views).filter(([, v]) => v.motion).map(([size, v]) => [size, motionRows(v.motion, models[i][size])])),
        animations: eachModel(models[i], (list) => list.map((a) => ({ ...publicAnimation(a), code: Object.fromEntries(Object.keys(FORMATS).map((f) => [f, animationCode(a, f, list)])) }))),
        exports: eachModel(models[i], (list) => Object.fromEntries(Object.keys(FORMATS).map((f) => [f, exportAll(list, f)]))),
        notes: [...new Set(Object.entries(page.views).flatMap(([size, v]) => (v.motion?.notes ?? []).map((n) => `${size}: ${n}`)))],
        warnings: page.warnings, variants: page.variants ?? null,
      };
    }),
  };
  if (options.export.length) await writeExports(dir, pages, models, options.export);
  await writeFile(path.join(dir, 'report.json'), JSON.stringify(report, null, 1));
  const data = JSON.stringify(report).replace(/</g, '\\u003c');
  // Functions as replacements, because "$&" in page data would otherwise be expanded.
  const html = asset('report.html').replace('/*STYLE*/', () => asset('style.css')).replace('/*VIEW*/', () => asset('report-view.js').replace(/^export /gm, '')).replace('/*DATA*/', () => data);
  await writeFile(path.join(dir, 'report.html'), html);
  return report;
}
