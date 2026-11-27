import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ldJson } from '../src/data/ld-json.mjs';

test('a "</script>" in a description cannot close the JSON-LD block', () => {
  const data = { description: 'Обект </script><script>alert(1)</script> край' };
  const out = ldJson(data);
  assert.ok(!out.includes('<'), out);
  assert.deepEqual(JSON.parse(out), data);
});

test('every JSON-LD block in src/ goes through ldJson', () => {
  const walk = (d) => readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.astro') ? [p] : [];
  });
  const bad = walk(new URL('../src', import.meta.url).pathname).flatMap((f) =>
    readFileSync(f, 'utf8').split('\n')
      .filter((l) => l.includes('ld+json') && l.includes('set:html') && !/set:html=\{ldJson\(/.test(l))
      .map((l) => `${f}: ${l.trim()}`));
  assert.deepEqual(bad, []);
});
