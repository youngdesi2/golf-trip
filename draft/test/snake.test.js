import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOrder } from '../engine/snake.js';

for (const [first, second] of [['blue', 'green'], ['green', 'blue']]) {
  test(`snake order with ${first} first`, () => {
    const o = buildOrder(first);
    assert.equal(o.length, 18);
    assert.deepEqual(o.map((x) => x.overall), Array.from({ length: 18 }, (_, i) => i + 1));
    assert.deepEqual(o.filter((x) => x.team === first).map((x) => x.overall), [1, 4, 5, 8, 9, 12, 13, 16, 17]);
    assert.deepEqual(o.filter((x) => x.team === second).map((x) => x.overall), [2, 3, 6, 7, 10, 11, 14, 15, 18]);
    assert.equal(o[17].team, second, 'the team that did not pick first owns pick 18 (Mr. Irrelevant)');
    assert.equal(o.filter((x) => x.team === 'blue').length, 9);
    // every round has one pick each, and alternates which team leads
    for (let r = 1; r <= 9; r++) assert.equal(new Set(o.filter((x) => x.round === r).map((x) => x.team)).size, 2);
  });
}
test('rejects bad input', () => {
  assert.throws(() => buildOrder('red'));
  assert.throws(() => buildOrder('blue', 0));
});
