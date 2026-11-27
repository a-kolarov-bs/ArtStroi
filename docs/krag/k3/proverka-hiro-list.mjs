// Тест на прехода: с движение хирото се вдига (transform, страничен отстъп);
// с „намаляване на движението“ — без никакъв transform. Изход 1 при пад.
import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:4381';
const b = await chromium.launch();
let fail = 0;
for (const [w, h] of [[390, 844], [1440, 900]]) for (const rm of ['no-preference', 'reduce']) {
  const p = await b.newPage({ viewport: { width: w, height: h }, reducedMotion: rm });
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  await p.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), h / 2);
  await p.waitForTimeout(400);
  const m = await p.evaluate(() => {
    const s = document.querySelector('section[aria-label="Начало"]');
    const r = s.getBoundingClientRect();
    return { t: getComputedStyle(s).transform, left: r.left, bottom: r.bottom, layoutBottom: s.parentElement.getBoundingClientRect().bottom };
  });
  const lifted = m.t !== 'none' && m.left > 2 && m.bottom < m.layoutBottom - 20;
  const ok = rm === 'reduce' ? (m.t === 'none' || m.t === 'matrix(1, 0, 0, 1, 0, 0)') && Math.abs(m.bottom - m.layoutBottom) < 1 : lifted;
  if (!ok) fail++;
  console.log(w, rm, ok ? 'OK' : 'PAD', JSON.stringify({ left: Math.round(m.left), bottom: Math.round(m.bottom), layoutBottom: Math.round(m.layoutBottom) }));
  await p.close();
}
await b.close();
process.exit(fail ? 1 : 0);
