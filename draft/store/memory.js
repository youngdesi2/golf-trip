import { VersionConflict } from './errors.js';

/**
 * In-memory storage adapter. Used by the tests, the local simulator and rehearsals that need no cloud account.
 *
 * Storage interface (every adapter, including the DynamoDB one, implements exactly this):
 *   getDraft(id)                           -> state | null
 *   putDraft(id, state, expectedVersion)   -> void. Throws VersionConflict unless the stored version equals expectedVersion
 *                                             (expectedVersion is null when creating). This is the optimistic lock that keeps
 *                                             double taps and simultaneous requests from corrupting a draft.
 *   appendEvents(id, events)               -> void   (append-only log)
 *   listEvents(id, afterSeq)               -> events with seq > afterSeq, in order
 *   getPlayers(id) / putPlayers(id, list)  -> profiles
 *   putRoles(id, { [tokenHash]: role })    -> void   (role = { type, team?, key, exp? })
 *   getRole(id, tokenHash)                 -> role | null
 *   putPins(id, { blue, green, commissioner }) / getPins(id)  -> salted PIN hashes only
 *   revokeSessions(id, key, exceptHash?)   -> removes every session token for that role key
 *   rateLimit(key, windowMs, max, now)     -> boolean (true = allowed)
 */
const clone = (x) => (x === undefined ? undefined : structuredClone(x));

export function createMemoryStore() {
  const drafts = new Map(), events = new Map(), players = new Map(), roles = new Map(), rates = new Map(), pins = new Map();
  return {
    async getDraft(id) { return clone(drafts.get(id)) ?? null; },
    async putDraft(id, state, expectedVersion) {
      const cur = drafts.get(id);
      const curVersion = cur ? cur.version : null;
      if (curVersion !== expectedVersion) throw new VersionConflict();
      drafts.set(id, clone(state));
    },
    async appendEvents(id, list) {
      const log = events.get(id) || [];
      events.set(id, log.concat(clone(list)));
    },
    async listEvents(id, afterSeq = 0) { return clone((events.get(id) || []).filter((e) => e.seq > afterSeq)); },
    async getPlayers(id) { return clone(players.get(id) || []); },
    async putPlayers(id, list) { players.set(id, clone(list)); },
    async putRoles(id, map) { roles.set(id, { ...(roles.get(id) || {}), ...clone(map) }); },
    async getRole(id, tokenHash) { return clone((roles.get(id) || {})[tokenHash]) ?? null; },
    async putPins(id, map) { pins.set(id, { ...(pins.get(id) || {}), ...clone(map) }); },
    async getPins(id) { return clone(pins.get(id) || {}); },
    async revokeSessions(id, key, exceptHash) {
      const m = roles.get(id) || {};
      for (const h of Object.keys(m)) if (m[h].key === key && h !== exceptHash) delete m[h];
    },
    async rateLimit(key, windowMs, max, now) {
      const hits = (rates.get(key) || []).filter((t) => now - t < windowMs);
      if (hits.length >= max) { rates.set(key, hits); return false; }
      hits.push(now); rates.set(key, hits); return true;
    },
  };
}
