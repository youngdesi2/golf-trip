import { createDraft } from '../engine/draft.js';
import { validateProfile } from '../engine/schema.js';
import { hashToken, makeToken } from './auth.js';

/**
 * Creates a draft room: stores the players, creates the draft, and mints the four secret links.
 * Returns the plaintext tokens ONCE (print them, never commit them). Only hashes are stored.
 * Captains are looked up from players flagged isCaptain, with their team given in `captains`.
 */
export async function bootstrapDraft(store, { id = 'main', players, captains, poolIds, now = Date.now(), ...options }) {
  const problems = players.flatMap((p) => validateProfile(p).map((e) => `${p.id ?? '?'}: ${e}`));
  if (problems.length) throw new Error(`Invalid player data:\n${problems.join('\n')}`);
  const ids = new Set(players.map((p) => p.id));
  if (ids.size !== players.length) throw new Error('Duplicate player ids');
  for (const id2 of [captains.blue, captains.green, ...poolIds]) if (!ids.has(id2)) throw new Error(`Unknown player id: ${id2}`);

  await store.putPlayers(id, players);
  await store.putDraft(id, createDraft({ id, captains, poolIds, now, ...options }), null);

  const tokens = { spectator: makeToken(), captainBlue: makeToken(), captainGreen: makeToken(), commissioner: makeToken() };
  await store.putRoles(id, {
    [hashToken(tokens.spectator)]: { type: 'spectator' },
    [hashToken(tokens.captainBlue)]: { type: 'captain', team: 'blue' },
    [hashToken(tokens.captainGreen)]: { type: 'captain', team: 'green' },
    [hashToken(tokens.commissioner)]: { type: 'commissioner' },
  });
  return tokens;
}
