import { h, renderReport } from './report-view.js';

const main = document.getElementById('main');
const form = document.getElementById('new');
const list = document.getElementById('runs');
const problem = document.getElementById('problem');
const STATES = { queued: 'Waiting', running: 'Running', done: 'Finished', failed: 'Failed' };
let runs = [];
let current = null;
let events = null;

async function api(path, body) {
  let response;
  try {
    response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('The TwinFrame server does not answer. Check that it is running.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `The server answered with an error (${response.status}).`);
  return data;
}

function drawRuns() {
  document.getElementById('empty').hidden = runs.length > 0;
  list.replaceChildren(...runs.map((run) => h('li', {}, h('button', { type: 'button', 'aria-current': run.id === current ? 'true' : null, onclick: () => { location.hash = run.id; } },
    h('span', { class: 'where' }, run.url.replace(/^https?:\/\//, '').replace(/\/$/, '')), h('span', { class: `state ${run.status}` }, `${STATES[run.status]}, ${new Date(run.created).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`)))));
}
async function refresh() {
  try {
    const data = await api('/api/runs');
    runs = data.runs;
    form.elements.pages.max = data.limits.pages;
    drawRuns();
  } catch (error) { list.replaceChildren(h('li', { class: 'error' }, error.message)); }
}

const message = (title, ...rest) => main.replaceChildren(h('div', { class: 'blank' }, h('h2', {}, title), ...rest));

function actionsFor(run, report) {
  const status = h('p', { class: 'error', role: 'alert' });
  const open = (build) => async () => {
    status.textContent = '';
    // Opened before the request, because browsers block windows that open later.
    const tab = window.open('about:blank');
    try {
      const { url } = await api(`/api/runs/${run.id}/open/${build}`, {});
      if (tab) { tab.opener = null; tab.location = url; } else location.href = url;
    } catch (error) { tab?.close(); status.textContent = error.message; }
  };
  const download = (build) => () => { location.href = `/api/runs/${run.id}/download/${build}`; };
  return h('div', {}, h('div', { class: 'actions' },
    report.builds.map((b) => h('button', { type: 'button', class: 'primary', onclick: open(b) }, `Open ${b}`)),
    report.builds.map((b) => h('button', { type: 'button', onclick: download(b) }, `Download ${b}`)),
    h('button', { type: 'button', onclick: download('all') }, 'Download everything')), status);
}

async function showReport(run) {
  message('Loading the report');
  try {
    const report = await api(`/api/runs/${run.id}/report.json`);
    if (current !== run.id) return;
    const root = h('div');
    renderReport(root, report, { base: `/api/runs/${run.id}/`, actions: actionsFor(run, report) });
    main.replaceChildren(root);
  } catch (error) { message('The report could not be loaded', h('p', { class: 'error' }, error.message)); }
}

function retry(run) {
  return h('button', { type: 'button', onclick: () => { form.elements.url.value = run.url; form.elements.url.focus(); } }, 'Use this address again');
}

function showProgress(run) {
  const log = h('ol', { class: 'log', role: 'log', 'aria-label': 'Progress' });
  const bar = h('div', { class: 'running' });
  const title = h('h2', {}, run.status === 'queued' ? 'Waiting for another run to finish' : 'Copying the page');
  main.replaceChildren(h('div', {}, title, h('p', {}, run.url), h('p', {}, 'Most pages take one to four minutes. You can leave this page. The run continues.'), bar, log));
  events = new EventSource(`/api/runs/${run.id}/events`);
  events.addEventListener('log', (e) => { log.append(h('li', {}, JSON.parse(e.data))); log.scrollTop = log.scrollHeight; });
  events.addEventListener('open', () => log.replaceChildren());
  events.addEventListener('status', async (e) => {
    const { status } = JSON.parse(e.data);
    if (status === 'running') title.textContent = 'Copying the page';
    if (status !== 'done' && status !== 'failed') { refresh(); return; }
    events.close();
    await refresh();
    if (current === run.id) select(run.id);
  });
}

async function select(id) {
  events?.close();
  current = id;
  drawRuns();
  if (!id) {
    message('No run selected', h('p', {}, 'Enter the address of a page to copy it. You get a mirror, which runs the original scripts offline, and a rebuild, which is clean HTML and CSS with the motion replayed.'));
    return;
  }
  const run = runs.find((r) => r.id === id);
  if (!run) message('This run does not exist', h('p', {}, 'It may have been deleted from the output folder.'));
  else if (run.status === 'done') await showReport(run);
  else if (run.status === 'failed') message('The page was not copied', h('p', {}, run.url), h('p', { class: 'error' }, run.error), retry(run));
  else showProgress(run);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  problem.hidden = true;
  const { url, mode, pages, fast, verify } = form.elements;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const run = await api('/api/runs', { url: url.value, mode: mode.value, pages: Number(pages.value), fast: fast.checked, verify: verify.checked });
    await refresh();
    url.value = '';
    location.hash = run.id;
    main.focus();
  } catch (error) {
    problem.textContent = error.message;
    problem.hidden = false;
    url.focus();
  } finally { button.disabled = false; }
});
window.addEventListener('hashchange', () => select(location.hash.slice(1) || null));
message('Loading');
await refresh();
select(location.hash.slice(1) || null);
