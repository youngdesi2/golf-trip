import { createHash, randomBytes } from 'node:crypto';

/**
 * No accounts. Four kinds of secret link, each a random token. Only a hash of each token is stored,
 * so a database leak does not hand out access. Roles are enforced on the server.
 *   spectator    anyone with the link: read and react
 *   captain      one per team: pick when on the clock, rank their own auto-pick queue
 *   commissioner everything
 */
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
export const makeToken = () => randomBytes(24).toString('base64url');

export async function authenticate(store, draftId, token) {
  if (!token) return null;
  return store.getRole(draftId, hashToken(token));
}

export function bearer(headers = {}) {
  const raw = headers.authorization || headers.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(raw);
  return m ? m[1].trim() : null;
}
