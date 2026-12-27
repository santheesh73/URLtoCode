import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { zipSync } from 'fflate';
import { launch } from './browser.js';
import { buildMirror, buildRebuild } from './build.js';
import { capturePage, crawlLinks } from './capture.js';
import { motion } from './motion.js';
import { parseTarget } from './net.js';
import { buildReport } from './report.js';
import { buildReact } from './react.js';
import { repair } from './repair.js';
import { Store } from './store.js';
import { designTokens, writeTokens } from './tokens.js';
import { verify } from './verify.js';

export const DEFAULTS = {
  mode: 'both', pages: 1, out: 'twinframe-out', fast: false, verify: true, baseline: true, headed: false, channel: undefined, userAgent: undefined, timeout: 45000, blockPrivate: false, export: [], repair: false, react: false,
};

/** Zips a folder. Already compressed media is stored as it is. */
export async function zipFolder(dir, prefix = '') {
  const files = {};
  for (const item of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const full = path.join(item.parentPath, item.name);
    const name = prefix + path.relative(dir, full).split(path.sep).join('/');
    files[name] = [await readFile(full), { level: /\.(png|jpe?g|webp|avif|gif|woff2?|mp4|webm|mp3|zip)$/i.test(name) ? 0 : 6 }];
  }
  return zipSync(files);
}

export async function recreate(input, options = {}, log = () => {}) {
  const o = { ...DEFAULTS, ...options };
  const url = parseTarget(input);
  const started = Date.now();
  const session = await launch(o);
  const { browser } = session;
  try {
    const store = new Store();
    const pages = [];
    const queue = [url];
    const seen = new Set(queue);
    while (queue.length && pages.length < o.pages) {
      const next = queue.shift();
      log(`Opening ${next}`);
      let page;
      try {
        page = await capturePage(browser, next, store, { analyse: motion, options: o, log });
      } catch (error) {
        if (!pages.length) throw error;
        pages[0].warnings.push(`${next} was not copied: ${error.message}`);
        continue;
      }
      if (pages.some((p) => p.finalUrl === page.finalUrl)) continue;
      pages.push(page);
      seen.add(page.finalUrl);
      for (const link of crawlLinks(page)) if (!seen.has(link)) { seen.add(link); queue.push(link); }
    }
    store.assign(pages[0].origin);
    for (const page of pages) motion.analyseViews(page.views);

    const name = `${new URL(pages[0].finalUrl).host}${new URL(pages[0].finalUrl).pathname}`.replace(/[^a-z0-9.-]+/gi, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'page';
    const dir = path.resolve(o.dir ?? path.join(o.out, name));
    for (const old of ['mirror', 'rebuild', 'shots', 'report.json', 'report.html', 'export', 'tokens', 'react', '.repair']) await rm(path.join(dir, old), { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const builds = o.mode === 'both' ? ['mirror', 'rebuild'] : [o.mode];
    if (builds.includes('mirror')) { log('Writing the mirror'); await buildMirror(store, pages, path.join(dir, 'mirror')); }
    if (builds.includes('rebuild')) { log('Writing the rebuild'); await buildRebuild(store, pages, path.join(dir, 'rebuild')); }

    let checks = null;
    let problem = null;
    let repairs = null;
    if (o.verify) {
      try {
        const { results, failures, originals } = await verify(session, { store, pages, builds, dir, options: o, log });
        checks = results;
        if (failures.length) problem = `Not everything could be checked. ${failures.join(' ')}`;
        if (o.repair) repairs = await repair(session, { store, pages, builds, dir, options: o, log, checks, originals });
      } catch (error) {
        problem = `The copy was written but could not be checked, so it has no score. ${error.message.split('\n')[0]}`;
      }
    }
    const tokens = designTokens(pages);
    await writeTokens(tokens, path.join(dir, 'tokens'));
    let react = null;
    if (o.react) { log('Writing the React project'); react = await buildReact(store, pages, path.join(dir, 'react'), tokens); }
    const report = await buildReport({ dir, input: url, store, pages, builds, checks, problem, repairs, tokens, react, options: o, seconds: Math.round((Date.now() - started) / 1000) });
    log('Packing the zip');
    const zip = `${dir}.zip`;
    await writeFile(zip, await zipFolder(dir, `${name}/`));
    return { dir, zip, report };
  } finally {
    await session.close();
  }
}
