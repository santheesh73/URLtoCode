import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { recreate } from '../src/pipeline.js';
import { scoreTable } from '../src/report.js';
import { serve } from '../src/serve.js';
import { startFixtures } from './fixtures/server.js';

export const temp = () => mkdtemp(path.join(tmpdir(), 'twinframe-'));

/** Copies one fixture, then stops the fixture servers, so everything after this runs without the original. */
export async function copyFixture(name, options = {}) {
  const site = await startFixtures();
  const out = await temp();
  try {
    const { dir, zip, report } = await recreate(`${site.url}/${name}${/\.html$|\?/.test(name) ? '' : '/'}`, { ...options, out });
    console.log(`\n${name}\n${scoreTable(report)}\n`);
    return { dir, zip, report, page: report.pages[0], clean: () => rm(out, { recursive: true, force: true }) };
  } finally { site.close(); }
}

export function assertTargets({ page, report }, targets = [['mirror', 99.9, 100], ['rebuild', 99.5, 95]]) {
  assert.equal(report.problem, null);
  for (const [build, pixels, motion] of targets) {
    for (const size of ['desktop', 'tablet', 'mobile']) {
      const score = page.scores[build][size];
      const why = `${build} ${size}: ${JSON.stringify(score)}\n${JSON.stringify(page.mismatches[build][size].list, null, 1)}`;
      assert.ok(score.pixels >= pixels, why);
      assert.ok(score.motion >= motion, why);
      assert.ok(score.checks.rest[1] > 0 && score.checks.movement[1] > 0, `nothing was measured: ${why}`);
    }
    assert.deepEqual(page.otherHosts[build], []);
  }
}

/** Opens a copy with the original gone. Records every request that leaves the copy's own server. */
export async function openCopy(folder, pathname, viewport = { width: 1440, height: 900 }, mobile = false) {
  const server = await serve(folder);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport, isMobile: mobile });
  const page = await context.newPage();
  const foreign = [];
  const own = [];
  const errors = [];
  page.on('request', (r) => { if (/^(https?|wss?):/.test(r.url())) (r.url().startsWith(server.url) ? own : foreign).push(r); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.url + pathname, { waitUntil: 'networkidle' });
  return { page, foreign, own, errors, url: server.url, close: async () => { await browser.close(); await server.close(); } };
}

export const row = (page, element, size = 'desktop') => page.motion[size].filter((r) => r.element === element);
