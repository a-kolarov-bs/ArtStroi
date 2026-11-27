import { chromium } from 'playwright';
const b = await chromium.launch(); let fail = 0;
for (const w of [390, 1440]) {
  const p = await (await b.newContext({ viewport: { width: w, height: 900 } })).newPage();
  await p.goto('http://localhost:4382/proekti/', { waitUntil: 'networkidle' });
  await p.focus('.chip[data-cat="all"]');
  const seen = [];
  for (let i = 0; i < 6; i++) { seen.push(await p.evaluate(() => document.activeElement.dataset.cat)); if (seen.at(-1) === 'Инфраструктура') break; await p.keyboard.press('Tab'); }
  await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  const a = await p.evaluate(() => ({ count: document.getElementById('proekti-count').textContent, pressed: document.querySelector('.chip[data-cat="Инфраструктура"]').getAttribute('aria-pressed'), visible: [...document.querySelectorAll('.project-grid-item')].filter((e) => !e.hidden).length, outline: getComputedStyle(document.activeElement).outlineStyle }));
  await p.keyboard.down('Shift'); for (let i = 0; i < 6; i++) { if (await p.evaluate(() => document.activeElement.dataset.cat) === 'all') break; await p.keyboard.press('Tab'); } await p.keyboard.up('Shift');
  await p.keyboard.press('Space'); await p.waitForTimeout(300);
  const c = await p.evaluate(() => document.getElementById('proekti-count').textContent);
  const ok = a.count === '6' && a.pressed === 'true' && a.visible === 6 && c === '55';
  if (!ok) fail++;
  console.log(w, ok ? 'OK' : 'FAIL', JSON.stringify({ tabOrder: seen, afterEnter: a, afterSpaceAll: c }));
}
await b.close(); process.exit(fail ? 1 : 0);
