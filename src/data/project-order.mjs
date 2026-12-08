// Order of the projects on the site (owner, 08.12.2026):
//   1. Drive folders numbered „1. …“, „2. …“ — by that number (ties: older first);
//   2. Drive folders without a number — newest first;
//   3. the 55 projects of the old site — as before, 1 → 55.
// Plain JS so tests/project-order.test.mjs can run it under node.

/**
 * @template {{ id: number, fromDrive?: boolean, order?: number | null }} T
 * @param {T[]} list
 * @returns {T[]}
 */
export function sortProjects(list) {
  const rank = (p) => (!p.fromDrive ? 2 : p.order == null ? 1 : 0);
  return [...list].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return a.order - b.order || a.id - b.id;
    if (ra === 1) return b.id - a.id;
    return a.id - b.id;
  });
}
