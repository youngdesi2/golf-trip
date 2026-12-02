import { createDraft } from '../engine/draft.js';
import { validateProfile } from '../engine/schema.js';
import { hashToken, makeToken, hashPin, pinProblems, randomPins } from './auth.js';

/**
 * Creates a draft room: stores the players, creates the draft, saves the PINs (hashed) and mints the
 * room link token. Returns the plaintext spectator token and PINs ONCE: hand them out, never commit them.
 * Pass `pins: { blue, green, commissioner }` to choose them, or leave it out for random six-digit PINs.
 */
export async function bootstrapDraft(store, { id = 'main', players, captains, poolIds, pins, now = Date.now(), ...options }) {
  const problems = players.flatMap((p) => validateProfile(p).map((e) => `${p.id ?? '?'}: ${e}`));
  if (problems.length) throw new Error(`Invalid player data:\n${problems.join('\n')}`);
  const ids = new Set(players.map((p) => p.id));
  if (ids.size !== players.length) throw new Error('Duplicate player ids');
  for (const id2 of [captains.blue, captains.green, ...poolIds]) if (!ids.has(id2)) throw new Error(`Unknown player id: ${id2}`);
  const finalPins = pins ?? randomPins();
  const bad = pinProblems(finalPins);
  if (bad.length) throw new Error(`Invalid PINs: ${bad.join('; ')}`);

  await store.putPlayers(id, players);
  await store.putDraft(id, createDraft({ id, captains, poolIds, now, ...options }), null);
  await store.putPins(id, Object.fromEntries(Object.entries(finalPins).map(([role, pin]) => [role, hashPin(pin)])));

  const spectator = makeToken();
  await store.putRoles(id, { [hashToken(spectator)]: { type: 'spectator', key: 'spectator' } });
  return { spectator, pins: finalPins };
}
