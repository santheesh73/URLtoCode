// Uses what the verifier found to improve a copy: one change at a time, on a second copy, kept only if it measures better.
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { VIEWPORTS } from './browser.js';
import { buildMirror, buildRebuild } from './build.js';
import { fetchAgain, recordAgain } from './capture.js';
import { motion as analyser } from './motion.js';
import { align } from './values.js';
import { verify } from './verify.js';

const ROUNDS = 3;
const MOST = 12; // attempts per round, because each one loads the copy at three sizes

// ---- which track made the mismatch ---------------------------------------------------------------------------------

const CSS_NAMES = { transform: ['transform', 'translate', 'rotate', 'scale'], clipPath: ['clip-path'], backgroundColor: ['background-color', 'background'] };
const cssNames = (prop) => CSS_NAMES[prop] ?? [prop];
const idsOf = (t) => t.ids ?? [t.id];
const pathOf = (motion, id) => (typeof id === 'string' ? id : motion.els[id].path);
const pathsOf = (motion, t) => idsOf(t).map((id) => pathOf(motion, id));
const styleNames = (t) => Object.keys({ ...t.props, ...t.style, ...(t.prop ? Object.fromEntries(t.prop.split(', ').map((p) => [p, 1])) : {}), ...Object.assign({}, ...(t.points ?? []).map(([, s]) => s?.style)) });
const hasClass = (t) => Object.keys(t.class ?? {}).length > 0 || Boolean(t.points?.some(([, s]) => Object.keys(s?.class ?? {}).length));
const phaseOf = (where) => (/^(pointing at|leaving) /.test(where) ? 'hover' : where === 'load' ? 'load' : where === 'loop' ? 'loop' : 'view');
const kindOf = (t) => (t.trigger ? t.trigger.on : t.type === 'loop' ? 'loop' : 'view');

/** The track behind a mismatch: one of the element itself if possible, else one that switches a class on it or around it. */
function trackOf(motion, { path: at, prop, where }) {
  const names = cssNames(prop);
  const rank = (t) => {
    if (t.type === 'content' || t.every) return Infinity;
    const paths = pathsOf(motion, t);
    const own = paths.includes(at);
    const around = own || paths.some((p) => at.startsWith(`${p} > `));
    const direct = names.some((n) => styleNames(t).includes(n));
    const cost = own && direct ? 0 : own && hasClass(t) ? 2 : around && hasClass(t) ? 4 : around && direct && /^(color|visibility)$/.test(prop) ? 6 : Infinity;
    return cost + (kindOf(t) === phaseOf(where) ? 0 : 1);
  };
  const best = motion.tracks.map((t, i) => [rank(t), i]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0];
  return best && best[0] < Infinity ? best[1] : -1;
}

// Presses lead from state to state, and timers and frames have their own clocks. There is no single track to correct.
const outside = (m) => !m.path || m.frame !== undefined || m.prop === 'text' || /^pressing |^on a timer$/.test(m.where);

/** Mismatches that share a track, the most visible first. */
function findings(check, page, index) {
  const out = [];
  for (const [size, { motion: result }] of Object.entries(check.rebuild ?? {})) {
    const { motion } = page.views[size];
    if (!result || !motion) continue;
    const groups = new Map();
    for (const m of result.mismatches) {
      if (outside(m)) continue;
      const track = trackOf(motion, m);
      const key = track < 0 ? `${m.path}|${m.prop}` : track;
      if (!groups.has(key)) groups.set(key, { page: index, size, track, element: m.element, path: m.path, list: [] });
      groups.get(key).list.push(m);
    }
    for (const g of groups.values()) {
      g.paths = [...new Set(g.list.map((m) => m.path))];
      // How much of the screen is wrong, times how often it was seen.
      g.impact = g.list.reduce((sum, m) => sum + (result.areas[m.path] ?? 0), 0);
      out.push(g);
    }
  }
  return out.sort((a, b) => b.impact - a.impact);
}

const CAUSES = { trigger: 'wrong trigger', curve: 'wrong curve or duration', state: 'wrong start or end state' };

/** The causes in the order in which the mismatches suggest them. */
function causesOf(list) {
  const wrongAt = new Set(list.filter((m) => m.kind === 'rest').map((m) => m.where));
  const moves = list.filter((m) => m.kind === 'movement');
  // It moved in another place, or stood where it should have moved.
  const first = moves.some((m) => m.only && wrongAt.has(m.where)) ? 'trigger' : wrongAt.size && !list.some((m) => m.kind === 'loop') ? 'state' : 'curve';
  return [first, ...Object.keys(CAUSES).filter((c) => c !== first)];
}

// ---- corrections from a second recording ---------------------------------------------------------------------------

/** The track of the new recording that describes the same movement. */
function twinOf(old, was, now, at) {
  const names = styleNames(old);
  const alike = (motion, t) => t.type === old.type && kindOf(t) === kindOf(old) && !t.every && pathsOf(motion, t).includes(at)
    && (names.some((n) => styleNames(t).includes(n)) || (hasClass(old) && hasClass(t)));
  const nth = was.tracks.filter((t) => alike(was, t)).indexOf(old);
  return now.tracks.filter((t) => alike(now, t))[nth] ?? null;
}

/** Puts an element of the new recording into the list of the old one. */
function carry(from, to, id) {
  if (typeof id === 'string' || id === undefined) return id;
  const at = to.els.findIndex((e) => e?.path === from.els[id].path);
  return at < 0 ? to.els.push(from.els[id]) - 1 : at;
}
function carryTrigger(from, to, trigger) {
  const point = (t) => (t && 'target' in t ? { ...t, target: carry(from, to, t.target) } : t);
  return { ...trigger, ...(trigger.enter ? { enter: point(trigger.enter) } : {}), ...(trigger.leave ? { leave: point(trigger.leave) } : {}), ...(trigger.on === 'hover' ? { target: carry(from, to, trigger.target) } : {}) };
}
const carryTrack = (from, to, t) => ({ ...t, ...(t.ids ? { ids: t.ids.map((id) => carry(from, to, id)) } : { id: carry(from, to, t.id) }), ...(t.trigger ? { trigger: carryTrigger(from, to, t.trigger) } : {}) });

function lineOf(motion, point, height) {
  if (!point || 'y' in point) return point?.y ?? null;
  const at = pathOf(motion, point.target);
  const place = motion.els.find((e) => e?.path === at)?.place ?? motion.els.flatMap((e) => e?.parents ?? []).find((p) => p.path === at);
  return place ? place.top + point.edge * place.h + point.offset - point.view * height : null;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameValue = (name, a, b) => {
  if (a === b) return true;
  const rows = typeof a === 'string' && typeof b === 'string' ? align(name, [a, b])?.rows : null;
  return Boolean(rows) && rows[0].every((v, i) => Math.abs(v - rows[1][i]) <= 0.005 * Math.max(1, Math.abs(v)));
};
const sameProps = (a, b) => same(Object.keys(a ?? {}).sort(), Object.keys(b ?? {}).sort()) && Object.keys(a ?? {}).every((n) => [0, 1].every((i) => sameValue(n, a[n][i], b[n][i])));
const sameTime = (a, b) => (!a && !b) || (Boolean(a) && Boolean(b) && Math.abs(a.duration - b.duration) <= Math.max(20, b.duration * 0.03) && a.ease === b.ease && (b.ease !== 'custom' || a.easing === b.easing));
const TIMING = ['duration', 'easing', 'ease', 'error', 'exact', 'keyframes', 'iterations', 'direction', 'stagger', 'whole', 'lag', 'alternate', 'frames', 'at'];
const pick = (from, keys) => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));

/** What the new recording says differently about one cause. Null when it confirms what the copy already does. */
function correction(cause, old, fresh, was, now, size) {
  const { height } = VIEWPORTS[size];
  if (cause === 'trigger') {
    if (old.type === 'steps') return same(old.points.map(([y]) => y), fresh.points.map(([y]) => y)) ? null : { action: 'took the scroll positions from a finer recording', apply: (t) => { t.points = fresh.points; } };
    if (kindOf(old) !== 'view' || !old.trigger) return null;
    const far = (k) => { const [a, b] = [lineOf(was, old.trigger[k], height), lineOf(now, fresh.trigger[k], height)]; return a === null || b === null ? a !== b : Math.abs(a - b) > 4; };
    if (!far('enter') && !far('leave') && Boolean(old.trigger.once) === Boolean(fresh.trigger.once) && Math.abs((old.delay ?? 0) - (fresh.delay ?? 0)) <= 30) return null;
    return { action: 'recorded again with 2 px scroll steps and took the new trigger', apply: (t, motion) => { t.trigger = carryTrigger(now, motion, fresh.trigger); t.delay = fresh.delay; if (fresh.back && !t.back) t.back = fresh.back; } };
  }
  if (cause === 'curve') {
    if (old.type === 'scroll' ? same(old.points.map(([y]) => y), fresh.points.map(([y]) => y)) && old.lag === fresh.lag : old.type === 'loop' ? sameTime(old, fresh) && same(old.frames, fresh.frames) : !fresh.duration || (sameTime(old, fresh) && sameTime(old.back, fresh.back) && Math.abs((old.stagger ?? 0) - (fresh.stagger ?? 0)) <= 10)) return null;
    return {
      action: 'recorded again and took the new curve and duration',
      apply: (t) => {
        for (const k of TIMING) delete t[k];
        Object.assign(t, pick(fresh, TIMING), t.type === 'scroll' ? { points: fresh.points } : {});
        if (t.back && fresh.back) t.back = { ...pick(fresh.back, TIMING), ...pick(t.back, ['props', 'style', 'class']), delay: fresh.back.delay };
      },
    };
  }
  if (old.type === 'loop') return null; // its frames came with the curve
  if (old.type === 'scroll' || old.type === 'steps') return same(old.points, fresh.points) ? null : { action: 'took the values from the new recording', apply: (t) => { t.points = fresh.points; } };
  const keys = ['props', 'style', 'class', 'keyframes'];
  if (sameProps(old.props, fresh.props) && sameProps(old.back?.props, fresh.back?.props) && ['style', 'class'].every((k) => same(old[k], fresh[k]) && same(old.back?.[k], fresh.back?.[k])) && same(old.keyframes, fresh.keyframes)) return null;
  return { action: 'took the start and end values from the new recording', apply: (t) => { Object.assign(t, pick(fresh, keys)); if (t.back && fresh.back) Object.assign(t.back, pick(fresh.back, keys)); } };
}

/** Everything worth trying for one finding, best guess first. */
function options(finding, was, recording) {
  const now = analyser.analyse(recording);
  const old = was.tracks[finding.track];
  if (!old) {
    const [m] = finding.list;
    const place = trackOf(now, m);
    if (place >= 0) {
      const names = styleNames(now.tracks[place]);
      return [{ cause: 'not recorded', action: 'added the movement from a new recording', apply: (motion) => {
        motion.tracks.push(carryTrack(now, motion, now.tracks[place]));
        for (const { id, style } of now.init) if (pathsOf(now, now.tracks[place]).includes(pathOf(now, id))) motion.init.push({ id: carry(now, motion, id), style: pick(style, names), class: {} });
      } }];
    }
    // Nothing moves here. The element simply looks different, so it gets the value that the original shows.
    const still = finding.list.filter((x) => x.where === 'whole run' && x.prop !== 'element' && x.original !== undefined);
    if (!still.length) return [];
    return [{ cause: CAUSES.state, action: 'set the value that the original shows', apply: (motion) => {
      for (const x of still) {
        let id = motion.els.findIndex((e) => e?.path === x.path);
        if (id < 0) id = motion.els.push({ path: x.path, label: x.element }) - 1;
        motion.init.push({ id, style: { [cssNames(x.prop)[0]]: x.original }, class: {} });
      }
    } }];
  }
  const out = [];
  const fresh = twinOf(old, was, now, pathsOf(was, old).find((p) => finding.paths.includes(p)) ?? pathsOf(was, old)[0]);
  if (fresh) {
    for (const cause of causesOf(finding.list)) {
      const found = correction(cause, old, fresh, was, now, finding.size);
      if (found) out.push({ cause: CAUSES[cause], action: found.action, apply: (motion) => found.apply(motion.tracks[finding.track], motion) });
    }
  }
  if (old.type === 'tween' && !old.exact && old.ease !== 'sampled') {
    // Every property gets its own recorded frames, so one track may become several.
    const raw = analyser.analyse(recording, null, true);
    const paths = pathsOf(was, old);
    const parts = raw.tracks.filter((t) => t.type === 'tween' && t.ease === 'sampled' && kindOf(t) === kindOf(old) && pathsOf(raw, t).every((p) => paths.includes(p)) && styleNames(t).every((n) => n in old.props));
    if (paths.every((p) => Object.keys(old.props).every((n) => parts.filter((t) => n in t.props && pathsOf(raw, t).includes(p)).length === 1))) {
      out.push({ cause: CAUSES.curve, action: 'replaced the curve by the recorded frames', apply: (motion) => { motion.tracks.splice(finding.track, 1, ...parts.map((t) => carryTrack(raw, motion, t))); } });
    }
  }
  return out;
}

// ---- measuring -------------------------------------------------------------------------------------------------------

/** The mean of all pixel and motion scores of the copies. */
export function total(checks, builds) {
  const all = checks.flatMap((c) => builds.flatMap((b) => Object.values(c[b]).flatMap(({ pixels, motion }) => [pixels.score, ...(motion?.score != null ? [motion.score] : [])])));
  return all.reduce((a, b) => a + b, 0) / all.length;
}
const wrongBy = (result) => {
  const count = new Map();
  for (const m of result?.motion?.mismatches ?? []) { const key = `${m.frame ?? ''}|${m.path}`; count.set(key, (count.get(key) ?? 0) + 1); }
  return count;
};

/** How far two measurements of the same thing lie apart: the original against itself, and the copy against itself. */
function noiseOf(checks, again, builds) {
  const noise = { pixels: 0, motion: 0, elements: new Map() };
  checks.forEach((check, i) => {
    for (const size of Object.keys(VIEWPORTS)) {
      const own = check.baseline?.[size];
      const pairs = builds.map((b) => [check[b][size], again[i][b][size]]).filter(([a, b]) => a && b);
      noise.pixels = Math.max(noise.pixels, own ? 1 - own.pixels.score : 0, ...pairs.map(([a, b]) => Math.abs(a.pixels.score - b.pixels.score)));
      noise.motion = Math.max(noise.motion, own?.motion?.score != null ? 1 - own.motion.score : 0, ...pairs.map(([a, b]) => Math.abs((a.motion?.score ?? 0) - (b.motion?.score ?? 0))));
      const flaky = (key, n) => noise.elements.set(`${i}|${size}|${key}`, Math.max(n, noise.elements.get(`${i}|${size}|${key}`) ?? 0));
      for (const [key, n] of wrongBy(own)) flaky(key, n);
      for (const [a, b] of pairs) { const [x, y] = [wrongBy(a), wrongBy(b)]; for (const key of new Set([...x.keys(), ...y.keys()])) flaky(key, Math.abs((x.get(key) ?? 0) - (y.get(key) ?? 0))); }
    }
  });
  return noise;
}

/** Whether fewer checks of the repaired element fail, beyond what differs from one measurement to the next. */
function improved(before, after, noise, { page, size, paths }) {
  const sum = (checks, spare) => { const wrong = wrongBy(checks[page].rebuild[size]); return paths.reduce((n, p) => n + Math.max(0, (wrong.get(`|${p}`) ?? 0) - (spare ? noise.elements.get(`${page}|${size}||${p}`) ?? 0 : 0)), 0); };
  return Boolean(after[page].rebuild[size]) && sum(after, false) < sum(before, true);
}

/** Why a change is not kept, or null if it is. */
export function verdict(before, after, builds, noise, target) {
  if (target && !improved(before, after, noise, target)) return 'the element itself did not improve';
  if (total(after, builds) <= total(before, builds)) return 'the total score did not rise';
  for (const [i, check] of before.entries()) {
    for (const build of builds) {
      for (const [size, was] of Object.entries(check[build])) {
        const is = after[i][build][size];
        if (!is) return `${size} could not be checked`;
        if (was.pixels.score - is.pixels.score > noise.pixels + 1e-9) return `${size} lost pixels`;
        if ((was.motion?.score ?? 0) - (is.motion?.score ?? 0) > noise.motion + 1e-9) return `motion got worse on ${size}`;
        const old = wrongBy(was);
        const mine = (key) => target?.page === i && target.size === size && target.paths.some((p) => key === `|${p}`);
        for (const [key, n] of wrongBy(is)) {
          if (!mine(key) && n - (old.get(key) ?? 0) > (noise.elements.get(`${i}|${size}|${key}`) ?? 0)) return `another element got worse on ${size}: ${is.motion.mismatches.find((m) => key === `${m.frame ?? ''}|${m.path}`).element}`;
        }
      }
    }
  }
  return null;
}

/** Applies one change to a second copy, measures it, and keeps it only if nothing got worse. */
export async function attempt(session, state, change) {
  const { store, pages, dir, log, noise } = state;
  const { builds } = change;
  const trial = path.join(dir, '.repair');
  const undo = await change.apply();
  let kept = false;
  try {
    await rm(trial, { recursive: true, force: true });
    if (builds.includes('mirror')) await buildMirror(store, pages, path.join(trial, 'mirror'));
    if (builds.includes('rebuild')) await buildRebuild(store, pages, path.join(trial, 'rebuild'));
    let results;
    let reason;
    // On a restless page something else can go wrong while the repair does its work. Then it is measured once more, by the same rules.
    for (let look = 0; look < 2; look++) {
      const seen = await verify(session, { store, pages, builds, dir: trial, options: { ...state.options, baseline: false }, log: () => {}, originals: state.originals });
      results = seen.results;
      reason = seen.failures[0] ?? verdict(state.checks, results, builds, noise, change.target);
      if (!reason || seen.failures.length || !change.target || !improved(state.checks, results, noise, change.target)) break;
    }
    const scores = { before: total(state.checks, state.builds), after: total(state.checks.map((c, i) => ({ ...c, ...pickBuilds(results[i], builds) })), state.builds) };
    if (reason) return { ...scores, kept, reason };
    kept = true;
    for (const [i, result] of results.entries()) {
      for (const build of builds) {
        state.checks[i][build] = result[build];
        for (const key of ['foreign', 'missing']) state.checks[i][key][build] = result[key][build];
      }
      await cp(path.join(trial, 'shots', String(i)), path.join(dir, 'shots', String(i)), { recursive: true });
    }
    // What was measured is what stays. Nothing is built again.
    for (const build of builds) { await rm(path.join(dir, build), { recursive: true, force: true }); await rename(path.join(trial, build), path.join(dir, build)); }
    return { ...scores, kept, reason: null };
  } finally {
    if (!kept) undo();
    await rm(trial, { recursive: true, force: true });
  }
}
const pickBuilds = (result, builds) => Object.fromEntries(builds.map((b) => [b, result[b]]));

/** A change to the motion of one page and size, with the way back. */
export const motionChange = (page, size, apply) => () => {
  const view = page.views[size];
  const old = view.motion;
  view.motion = structuredClone(old);
  apply(view.motion);
  return () => { view.motion = old; };
};

// ---- rounds ------------------------------------------------------------------------------------------------------------

export async function repair(session, { store, pages, builds, dir, options: o, log, checks, originals }) {
  const state = { store, pages, builds, dir, options: o, log, checks, originals, noise: null };
  const entries = [];
  const start = total(checks, builds);
  const missing = () => checks.flatMap((check, i) => [...new Set(builds.flatMap((b) => check.missing[b] ?? []))].map((file) => ({ page: i, file, url: store.wanted.get(file) })).filter((m) => m.url));
  const given = new Set();
  let rounds = 0;

  /** Two measurements of an unchanged copy, taken once and only if there is something to repair. */
  const prepare = async () => {
    if (state.noise) return;
    log('repair: measuring how steady the scores are');
    const { results } = await verify(session, { store, pages, builds, dir, options: { ...o, baseline: false }, log: () => {}, originals });
    state.noise = noiseOf(checks, results, builds);
  };
  const run = async (round, facts, change) => {
    await prepare();
    log(`repair, round ${round}: ${facts.element}, ${facts.cause}`);
    const result = await attempt(session, state, change);
    entries.push({ round, ...facts, tried: true, ...result });
    log(`repair, round ${round}: ${result.kept ? 'kept' : `reverted, ${result.reason}`}`);
    return result.kept;
  };
  const skip = (round, facts, reason) => { const now = total(checks, builds); entries.push({ round, ...facts, tried: false, before: now, after: now, kept: false, reason }); };

  while (rounds < ROUNDS) {
    const round = rounds + 1;
    let tries = 0;
    let better = false;
    const files = missing().filter((m) => !given.has(m.url));
    const found = builds.includes('rebuild') ? checks.flatMap((check, i) => findings(check, pages[i], i)) : [];
    if (!files.length && !found.length) break;
    rounds = round;

    // A missing file can leave a hole anywhere on the page, so it comes first.
    for (const { page, file, url } of files) {
      given.add(url);
      const facts = { page, size: 'all', element: file, cause: 'missing file', action: 'fetched it again' };
      const entry = await fetchAgain(session.browser, store, url, pages[page].finalUrl, o);
      if (!entry) { skip(round, { ...facts, action: 'asked for it again' }, 'the original does not deliver it either'); continue; }
      tries++;
      store.pathOf(entry.url);
      if (await run(round, facts, { builds, target: null, apply: () => () => store.remove(entry.url) })) better = true;
    }

    const recordings = new Map();
    const recordGroup = async (group) => {
      const mine = found.filter((f) => `${f.page}|${f.size}` === group);
      const [{ page, size }] = mine;
      const { motion } = pages[page].views[size];
      const paths = mine.flatMap((f) => [...f.paths, ...(motion.tracks[f.track] ? pathsOf(motion, motion.tracks[f.track]) : [])]);
      log(`repair, round ${round}: recording ${size} again`);
      const hover = mine.some((f) => f.list.some((m) => phaseOf(m.where) === 'hover'));
      recordings.set(group, await recordAgain(session.browser, size, pages[page].finalUrl, { paths, hover }, { analyse: analyser, options: o, log: () => {} }).catch((error) => error));
    };
    // The sizes of one page side by side, as in the first recording.
    for (const page of new Set(found.map((f) => f.page))) await Promise.all([...new Set(found.filter((f) => f.page === page).map((f) => `${page}|${f.size}`))].map(recordGroup));
    // Positions in the list of tracks shift when one is split, so a track is remembered by itself.
    const tracks = found.map((f) => pages[f.page].views[f.size].motion.tracks[f.track]);
    for (const [k, finding] of found.entries()) {
      const { page, size, element } = finding;
      const facts = { page, size, element };
      const view = pages[page].views[size];
      const recording = recordings.get(`${page}|${size}`);
      if (recording instanceof Error) { skip(round, { ...facts, cause: 'unknown', action: 'none' }, `the page could not be recorded again: ${recording.message.split('\n')[0]}`); continue; }
      if (tracks[k]) finding.track = view.motion.tracks.findIndex((t) => same(t, tracks[k]));
      if (tracks[k] && finding.track < 0) continue; // an earlier repair of this round has changed it
      const list = options(finding, view.motion, recording);
      if (!list.length) { skip(round, { ...facts, cause: 'unknown', action: 'none' }, 'a new recording says nothing that the copy does not already do'); continue; }
      for (const { cause, action, apply } of list) {
        if (tries >= MOST) { skip(round, { ...facts, cause, action: 'none' }, `the limit of ${MOST} attempts per round was reached`); break; }
        tries++;
        if (await run(round, { ...facts, cause, action }, { builds: ['rebuild'], target: { page, size, paths: finding.paths }, apply: motionChange(pages[page], size, apply) })) { better = true; break; }
      }
    }
    if (!better) break;
  }
  return { rounds, before: start, after: total(checks, builds), outside: checks.reduce((n, c) => n + Object.values(c.rebuild ?? {}).reduce((k, r) => k + (r.motion?.mismatches.filter(outside).length ?? 0), 0), 0), log: entries };
}
