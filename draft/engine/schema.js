/**
 * Data structures for Draft Night. Hand-written validators so the same file runs in Node and the browser.
 * Players are identified by a stable lowercase slug id, for example "desi" or "jeff-giovannone".
 * All other data refers to players by id, never by display name.
 */
export const REQUIRED_FOR_DRAFT = ['name', 'photo', 'handicapIndex'];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Player profile (private backend data).
 * {
 *   id, name, nickname?, photo? (storage key, not a public URL), isCaptain?,
 *   handicapIndex?, ghin?, showGhin?, homeCourse?, hometown?,
 *   strengths?: string[], weakness?, hotTake?, walkUpSong?, knownFor?, quote?, bio?
 * }
 * There are deliberately no ratings. Cards show facts and personality, not scores.
 */
export function validateProfile(p) {
  const errs = [];
  if (!p || typeof p !== 'object') return ['profile must be an object'];
  if (typeof p.id !== 'string' || !SLUG.test(p.id)) errs.push('id must be a lowercase slug such as "jeff-giovannone"');
  if (typeof p.name !== 'string' || !p.name.trim()) errs.push('name is required');
  if (p.handicapIndex != null && !(Number.isFinite(p.handicapIndex) && p.handicapIndex >= -10 && p.handicapIndex <= 54)) errs.push('handicapIndex must be a number from -10 to 54');
  if (p.strengths != null && !(Array.isArray(p.strengths) && p.strengths.every((x) => typeof x === 'string'))) errs.push('strengths must be a list of strings');
  return errs;
}

/** Required fields still missing. The commissioner view shows a "profile incomplete" badge for these. */
export function missingForDraft(p) {
  return REQUIRED_FOR_DRAFT.filter((k) => p[k] == null || p[k] === '');
}

/** What spectators and captains may see. GHIN is only included when showGhin is true. */
export function toPublicPlayer(p) {
  const { ghin, showGhin, ...rest } = p;
  const out = { ...rest };
  if (showGhin && ghin) out.ghin = ghin;
  return out;
}

/** Commissioner view: everything except it also reports what is missing. */
export function toCommissionerPlayer(p) {
  return { ...p, missing: missingForDraft(p) };
}
