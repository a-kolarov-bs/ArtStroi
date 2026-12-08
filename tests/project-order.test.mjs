// The order of the projects on the site: numbered Drive folders by number,
// then the other Drive projects newest first, then the 55 old ones 1 → 55.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortProjects } from '../src/data/project-order.mjs';

test('numbered first, then unnumbered Drive newest first, then the old site 1 → 55', () => {
  const list = [
    { id: 1 }, { id: 2 }, { id: 55 },
    { id: 56, fromDrive: true },
    { id: 57, fromDrive: true, order: 2 },
    { id: 58, fromDrive: true },
    { id: 59, fromDrive: true, order: 1 },
    { id: 60, fromDrive: true, order: 10 },
    { id: 61, fromDrive: true, order: 2 },
  ];
  assert.deepEqual(sortProjects(list).map((p) => p.id), [59, 57, 61, 60, 58, 56, 1, 2, 55]);
});

test('without any numbered folder: Drive newest first, then the old site; the input is not changed', () => {
  const list = [{ id: 2 }, { id: 1 }, { id: 56, fromDrive: true }, { id: 57, fromDrive: true }];
  assert.deepEqual(sortProjects(list).map((p) => p.id), [57, 56, 1, 2]);
  assert.deepEqual(list.map((p) => p.id), [2, 1, 56, 57]);
});
