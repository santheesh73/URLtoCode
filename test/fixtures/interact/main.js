const $ = (s) => document.querySelector(s);
const all = (s) => [...document.querySelectorAll(s)];

$('#menu-button').addEventListener('click', () => {
  const open = $('#menu').classList.toggle('open');
  $('#menu-button').setAttribute('aria-expanded', open);
});

const slides = all('.slide');
let slide = 0;
setInterval(() => { slides[slide].classList.remove('on'); slide = (slide + 1) % slides.length; slides[slide].classList.add('on'); }, 1500);

const typed = $('#typed');
if (typed) {
  const words = ['jazz', 'news', 'tide'];
  let w = 0;
  let n = 4;
  let way = -1;
  const type = () => {
    n += way;
    if (n === 0) { way = 1; w = (w + 1) % words.length; }
    typed.textContent = words[w].slice(0, n) || '\u00a0';
    const full = n === words[w].length && way === 1;
    if (full) way = -1;
    setTimeout(type, full ? 1200 : 120);
  };
  setTimeout(type, 1200);
}

function animate(ms, draw, ease = (p) => 1 - (1 - p) ** 3) {
  const start = performance.now();
  const step = (now) => { const p = Math.min(1, Math.max(0, (now - start) / ms)); draw(ease(p)); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

const pulse = $('#pulse');
if (pulse) {
  const ctx = $('#wave').getContext('2d');
  const loop = (t) => {
    const p = (t % 2400) / 1200;
    pulse.setAttribute('r', 20 + 20 * (p < 1 ? p : 2 - p));
    ctx.clearRect(0, 0, 300, 120);
    ctx.fillStyle = '#1f5fb3';
    for (let x = 0; x < 300; x += 20) ctx.fillRect(x, 60 + 40 * Math.sin(x / 40 + t / 400), 12, 12);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  animate(900, (p) => $('#bar').setAttribute('width', 10 + 70 * p));
}

new IntersectionObserver((entries, io) => {
  if (!entries[0].isIntersecting) return;
  io.disconnect();
  animate(800, (p) => { $('#count').textContent = Math.round(480 * p); });
}).observe($('#count'));

const tabs = all('[role="tab"]');
for (const tab of tabs) {
  tab.addEventListener('click', () => {
    for (const t of tabs) { t.setAttribute('aria-selected', t === tab); document.getElementById(t.getAttribute('aria-controls')).hidden = t !== tab; }
  });
}
for (const b of all('.filter')) b.addEventListener('click', () => { for (const li of all('.list li')) li.classList.toggle('gone', Boolean(b.dataset.kind) && li.dataset.kind !== b.dataset.kind); });

let shown = false;
$('#more').addEventListener('click', () => {
  shown = !shown;
  const [from, to] = shown ? [0, 80] : [80, 0];
  animate(400, (p) => { $('#detail').style.height = `${from + (to - from) * p}px`; });
});

$('#open')?.addEventListener('click', () => {
  const map = document.createElement('div');
  map.className = 'map';
  map.innerHTML = '<p>You are here.</p><button id="close">Close</button>';
  document.body.append(map);
  map.querySelector('button').addEventListener('click', () => map.remove());
});

let page = 1;
const turn = (to) => { page = Math.min(3, Math.max(1, to)); $('#page').textContent = `Page ${page}`; };
$('#next')?.addEventListener('click', () => turn(page + 1));
$('#prev')?.addEventListener('click', () => turn(page - 1));
