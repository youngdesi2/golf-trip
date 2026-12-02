import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * No accounts. Two kinds of secret:
 *
 *  1. The room link (a spectator token). Anyone with the link can watch and react.
 *  2. A PIN per captain, and one for the commissioner. Entering a PIN on the room page signs that
 *     person in as that role. The server answers a correct PIN with a session token for the role;
 *     the page keeps it and sends it with every request. Roles are enforced on the server.
 *
 * PINs are stored only as salted scrypt hashes. Session tokens are random and stored only as hashes,
 * expire after 12 hours, and are revoked when the commissioner changes that role's PIN.
 */
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
export const makeToken = () => randomBytes(24).toString('base64url');

export const PIN_RE = /^\d{4,8}$/;
export const PIN_ROLES = ['blue', 'green', 'commissioner'];
export const SESSION_MS = 12 * 60 * 60 * 1000;

export function hashPin(pin, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(String(pin), salt, 32).toString('hex') };
}
export function verifyPin(pin, rec) {
  if (!rec || !PIN_RE.test(String(pin))) return false;
  const a = scryptSync(String(pin), rec.salt, 32), b = Buffer.from(rec.hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
export const randomPin = (len = 6) => String(randomInt(0, 10 ** len)).padStart(len, '0');

/** Returns a list of problems with a { blue, green, commissioner } PIN set. Empty list means fine. */
export function pinProblems(pins) {
  const errs = [];
  for (const r of PIN_ROLES) if (!PIN_RE.test(String(pins?.[r] ?? ''))) errs.push(`${r} PIN must be 4 to 8 digits`);
  const vals = PIN_ROLES.map((r) => String(pins?.[r]));
  if (new Set(vals).size !== vals.length) errs.push('each PIN must be different');
  return errs;
}
/** Six random digits each, all different. */
export function randomPins() {
  for (;;) { const p = { blue: randomPin(), green: randomPin(), commissioner: randomPin() }; if (!pinProblems(p).length) return p; }
}

export async function authenticate(store, draftId, token, now = Date.now()) {
  if (!token) return null;
  const rec = await store.getRole(draftId, hashToken(token));
  if (!rec) return null;
  if (rec.exp && rec.exp <= now) return null;
  return rec;
}

export function bearer(headers = {}) {
  const raw = headers.authorization || headers.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(raw);
  return m ? m[1].trim() : null;
}
