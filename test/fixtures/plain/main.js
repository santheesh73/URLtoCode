AOS.init({ duration: 700, once: true });

const io = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) { entry.target.classList.add('seen'); io.unobserve(entry.target); }
}, { threshold: 0.25 });
document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

customElements.define('quote-card', class extends HTMLElement {
  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'closed' });
    this.root.innerHTML = '<style>blockquote{margin:0;padding:24px;border:2px solid #0b6e4f;font-size:22px}</style><blockquote>...</blockquote>';
  }
  async connectedCallback() {
    const data = await (await fetch('/api/quote?fresh=1')).json();
    this.root.querySelector('blockquote').textContent = data.text;
  }
});

const xhr = new XMLHttpRequest();
xhr.open('POST', '/api/score');
xhr.onload = () => { document.getElementById('score').textContent = `Joints cut this week: ${JSON.parse(xhr.responseText).total}`; };
xhr.send(JSON.stringify({ values: [12, 30, 7] }));

const sheet = document.getElementById('dynamic').sheet;
sheet.insertRule('.inserted{color:#fff;background:#6d597a;padding:16px 20px;display:inline-block}');

const canvas = document.getElementById('grain');
const ctx = canvas.getContext('2d');
for (let i = 0; i < 24; i++) {
  ctx.strokeStyle = `hsl(28 45% ${35 + i}%)`;
  ctx.beginPath();
  for (let x = 0; x <= 600; x += 10) ctx.lineTo(x, 10 + i * 6 + Math.sin(x / 60 + i / 3) * 8);
  ctx.stroke();
}

const swatch = document.getElementById('swatch');
let raf;
function slide(to) {
  cancelAnimationFrame(raf);
  const from = Number(swatch.dataset.x || 0);
  const start = performance.now();
  const tick = (now) => {
    const p = Math.min(1, Math.max(0, (now - start) / 300));
    const x = from + (to - from) * (1 - (1 - p) ** 3);
    swatch.dataset.x = x;
    swatch.style.transform = `translateX(${x}px)`;
    if (p < 1) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
swatch.addEventListener('mouseenter', () => slide(24));
swatch.addEventListener('mouseleave', () => slide(0));
