import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { UserError, isTracker, startGuardProxy, upstreamProxy } from './net.js';

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844, mobile: true },
};

export const inject = (name) => readFileSync(new URL(`./inject/${name}.js`, import.meta.url), 'utf8');

export async function launch({ headed = false, channel, blockPrivate = false } = {}) {
  const guard = blockPrivate ? await startGuardProxy() : null;
  const upstream = upstreamProxy();
  const proxy = guard ? { server: guard.url } : upstream ? { server: upstream, bypass: process.env.NO_PROXY || process.env.no_proxy || '127.0.0.1,localhost' } : undefined;
  const args = ['--hide-scrollbars', '--force-color-profile=srgb'];
  if (guard) args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
  const browser = await chromium.launch({ headless: !headed, channel, proxy, args }).catch((e) => {
    guard?.close();
    throw e;
  });
  return { browser, guard, close: async () => { await browser.close().catch(() => {}); guard?.close(); } };
}

export async function newContext(browser, viewport, { userAgent, bypassCSP = true } = {}) {
  const { width, height, mobile = false } = VIEWPORTS[viewport];
  const mobileAgent = `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/${browser.version().split('.')[0]}.0.0.0 Mobile Safari/537.36`;
  const context = await browser.newContext({
    viewport: { width, height },
    screen: { width, height },
    deviceScaleFactor: 1,
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
    bypassCSP,
    userAgent: userAgent || (mobile ? mobileAgent : undefined),
  });
  await context.route((url) => isTracker(url.href), (route) => route.abort());
  return context;
}

const BOT_TITLE = /^(just a moment|attention required|access (to this page has been )?denied|are you (a )?(human|robot)|robot check|verify(ing)? you are human|checking your browser|pardon our interruption|security check|human verification|please wait\.\.\. \| cloudflare|ddos-guard|one more step|captcha)/i;

/** Navigates and fails with a plain explanation when the page is not a normal page. */
export async function open(page, url, timeout = 45000) {
  let response;
  try {
    response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  } catch (error) {
    const reason = error.message.split('\n')[0].replace(/^page\.goto: /, '');
    throw new UserError(/Timeout/.test(reason) ? `The page did not answer within ${timeout / 1000} s.` : `Could not open the page: ${reason}`);
  }
  if (!response) throw new UserError('The page returned no response.');
  const status = response.status();
  const title = await page.title();
  if (response.headers()['x-twinframe-refused']) throw new UserError(await response.text());
  if (BOT_TITLE.test(title.trim())) throw new UserError(`The site shows a bot check ("${title.trim()}"). TwinFrame does not bypass bot protection.`);
  if (status >= 400) throw new UserError(`The page answered HTTP ${status}${title ? ` ("${title}")` : ''}. Nothing was copied.`);
  if (!/html/.test(response.headers()['content-type'] || 'text/html')) throw new UserError(`The URL is not a web page (${response.headers()['content-type']}).`);
  // A stuck third-party request must not block the copy, so "load" is only waited for, not required.
  await page.waitForLoadState('load', { timeout: Math.min(timeout, 20000) }).catch(() => {});
  return response;
}

export const MAX_SHOT = 15000;
let lastShot = Promise.resolve();

/** Full-page screenshot with every CSS or WAAPI animation at a defined point. */
export async function screenshot(page) {
  await page.evaluate(async () => {
    const roots = [document];
    for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    const settle = () => {
      for (const a of new Set(roots.flatMap((r) => r.getAnimations()))) {
        try {
          if (a.effect.getComputedTiming().endTime === Infinity) { a.pause(); a.currentTime = a.effect.getComputedTiming().delay || 0; } else if (a.playState !== 'finished') a.finish();
        } catch { /* a detached or scroll-driven animation cannot be finished */ }
      }
    };
    for (const root of roots) for (const v of root.querySelectorAll('video')) { v.pause(); try { v.currentTime = 0; } catch { /* no media */ } }
    settle();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    settle();
  });
  const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, innerHeight));
  const { width } = page.viewportSize();
  const shoot = () => page.screenshot({ fullPage: true, clip: { x: 0, y: 0, width, height: Math.min(height, MAX_SHOT) }, timeout: 20000 });
  // Several full-page pictures at the same time can starve each other, so they are taken one by one.
  const turn = lastShot.then(async () => {
    await page.bringToFront();
    return shoot().catch(shoot);
  });
  lastShot = turn.catch(() => {});
  return turn;
}
