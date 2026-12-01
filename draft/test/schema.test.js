import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProfile, toPublicPlayer, toCommissionerPlayer, missingForDraft, cardTier, overallRating } from '../engine/schema.js';
import { room } from './helpers.js';
import { fakePlayers } from '../dev/fixtures.js';

test('fixture players are all valid', () => {
  for (const p of fakePlayers()) assert.deepEqual(validateProfile(p), [], p.id);
});

test('validation catches bad data', () => {
  assert.ok(validateProfile({ id: 'Bad Id', name: 'x' }).length);
  assert.ok(validateProfile({ id: 'ok', name: '' }).length);
  assert.ok(validateProfile({ id: 'ok', name: 'x', ratings: { driving: 120 } }).length);
  assert.ok(validateProfile({ id: 'ok', name: 'x', ratings: { swagger: 50 } }).length);
  assert.ok(validateProfile({ id: 'ok', name: 'x', handicapIndex: 80 }).length);
  assert.deepEqual(validateProfile({ id: 'ok', name: 'x' }), []);
});

test('missing fields render gracefully and are reported to the commissioner', () => {
  const bare = { id: 'bare', name: 'Bare Bones' };
  assert.deepEqual(missingForDraft(bare), ['photo', 'handicapIndex']);
  assert.equal(overallRating(bare), null);
  assert.equal(cardTier(bare), 'bronze');
  assert.deepEqual(toCommissionerPlayer(bare).missing, ['photo', 'handicapIndex']);
});

test('GHIN is never shown unless showGhin is true', () => {
  const hidden = toPublicPlayer({ id: 'a', name: 'A', ghin: '123', showGhin: false });
  assert.equal('ghin' in hidden, false);
  assert.equal(toPublicPlayer({ id: 'a', name: 'A', ghin: '123', showGhin: true }).ghin, '123');
});

test('the API hides GHIN from spectators and captains, and shows completeness to the commissioner', async () => {
  const r = await room();
  for (const token of [r.tokens.spectator, r.tokens.captainBlue]) {
    const res = await r.get(token, '/draft/main/players');
    assert.equal(res.body.players.length, 20);
    assert.ok(res.body.players.every((p) => !('ghin' in p) && p.tier));
  }
  const c = await r.get(r.tokens.commissioner, '/draft/main/players');
  assert.ok(c.body.players.every((p) => Array.isArray(p.missing)));
});
