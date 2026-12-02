import { applyCommand, getView, COMMANDS } from '../engine/draft.js';
import { toPublicPlayer, toCommissionerPlayer } from '../engine/schema.js';
import { VersionConflict } from '../store/errors.js';
import { authenticate, bearer, hashToken, makeToken, hashPin, verifyPin, PIN_RE, PIN_ROLES, SESSION_MS } from './auth.js';

/**
 * Transport-agnostic API. A Lambda handler, a local dev server and the tests all call handle().
 *
 *   handle({ method, path, query, headers, body }) -> { status, body, broadcast? }
 *
 * `broadcast` tells the transport what to push to every connected WebSocket client:
 *   { type: 'state', draft: <view> } plus { type: 'event', event } per new event.
 *
 * Routes (all need  Authorization: Bearer <token>):
 *   GET  /draft/:id               current view (state, on the clock, rosters, available players) with serverNow
 *   GET  /draft/:id/players       player cards. Spectators and captains never see GHIN. The commissioner also sees what is missing
 *   GET  /draft/:id/events        event log, ?after=<seq> to catch up after a dropped connection
 *   POST /draft/:id/commands      { type, ...payload }  see COMMANDS in engine/draft.js
 *   POST /draft/:id/reactions     { emoji }  throttled, broadcast only, never stored
 *   POST /draft/:id/login         { pin }  any valid token. A correct captain or commissioner PIN returns a session token for that role.
 *                                 Attempts are limited per client, so a PIN cannot be guessed.
 *   POST /draft/:id/pins          { role, pin }  commissioner only. Changes that role's PIN and signs out everyone using the old one.
 */
const STATUS_FOR = {
  FORBIDDEN: 403, UNKNOWN_COMMAND: 400, INVALID: 400,
  BAD_STATE: 409, NOT_YOUR_TURN: 409, STALE_PICK: 409, ALREADY_DRAFTED: 409, ALREADY_FLIPPED: 409, ALREADY_SET: 409,
  PAUSED: 409, NOT_LIVE: 409, DRAFT_COMPLETE: 409, NOTHING_TO_UNDO: 409, NOT_IN_POOL: 422, NO_PLAYERS_LEFT: 409,
};
const EMOJI = new Set(['🔥', '👏', '😂', '😱', '💀', '🐐', '🍺', '⛳', '🚨']);
const MAX_RETRIES = 4;
const LOGIN_WINDOW_MS = 10 * 60 * 1000, LOGIN_MAX = 8;

const reply = (status, body, broadcast) => ({ status, body, ...(broadcast ? { broadcast } : {}) });
const errorReply = (error, extra = {}) => reply(STATUS_FOR[error.code] || 400, { error, ...extra });

export function createApi({ store, now = Date.now, rng = Math.random }) {
  async function playersMap(draftId) {
    const list = await store.getPlayers(draftId);
    return Object.fromEntries(list.map((p) => [p.id, p]));
  }

  /**
   * Runs one command. The timer is lazy: before every command, an expired clock is settled first with an
   * auto-pick, so a pick that arrives after the clock ran out is rejected as stale. Optimistic locking plus
   * retry means two simultaneous requests can never both win the same pick.
   */
  async function runCommand(draftId, role, cmd) {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const base = await store.getDraft(draftId);
      if (!base) return reply(404, { error: { code: 'NOT_FOUND', message: 'No such draft' } });
      const players = await playersMap(draftId);
      const t = now();
      const ctx = { now: t, role, rng, players };
      let state = base, dirty = false;
      const events = [];

      const lazy = applyCommand(state, { type: 'tick' }, ctx);
      if (lazy.ok && !lazy.noop) { state = lazy.state; events.push(...lazy.events); dirty = true; }

      let failure = null;
      if (cmd.type !== 'tick') {
        const r = applyCommand(state, cmd, ctx);
        if (!r.ok) failure = r.error;
        else if (!r.noop) { state = r.state; events.push(...r.events); dirty = true; }
      }

      if (dirty) {      // save whenever the state changed, even if no event was produced
        try { await store.putDraft(draftId, state, base.version); }
        catch (e) { if (e instanceof VersionConflict) continue; throw e; }
        if (events.length) await store.appendEvents(draftId, events);
      }
      const view = getView(state, t);
      if (failure) return errorReply(failure, { draft: view });
      return reply(200, { draft: view, events }, events.length ? { state: view, events } : undefined);
    }
    return reply(503, { error: { code: 'BUSY', message: 'Draft is busy, try again' } });
  }

  async function handle(req) {
    const { method = 'GET', path = '', query = {}, headers = {}, body } = req;
    const m = /^\/draft\/([\w-]+)(?:\/(players|events|commands|reactions|login|pins))?\/?$/.exec(path);
    if (!m) return reply(404, { error: { code: 'NOT_FOUND', message: 'Unknown route' } });
    const [, draftId, sub] = m;

    const role = await authenticate(store, draftId, bearer(headers), now());
    if (!role) return reply(401, { error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token' } });

    if (!sub && method === 'GET') {
      const state = await store.getDraft(draftId);
      if (!state) return reply(404, { error: { code: 'NOT_FOUND', message: 'No such draft' } });
      return reply(200, { draft: getView(state, now()), role });
    }
    if (sub === 'players' && method === 'GET') {
      const list = await store.getPlayers(draftId);
      const shape = role.type === 'commissioner' ? toCommissionerPlayer : toPublicPlayer;
      return reply(200, { players: list.map(shape) });
    }
    if (sub === 'events' && method === 'GET') {
      const after = Number.parseInt(query.after ?? '0', 10) || 0;
      return reply(200, { events: await store.listEvents(draftId, after) });
    }
    if (sub === 'commands' && method === 'POST') {
      if (!body || typeof body.type !== 'string') return reply(400, { error: { code: 'INVALID', message: 'type is required' } });
      if (!COMMANDS.includes(body.type) && body.type !== 'tick') return errorReply({ code: 'UNKNOWN_COMMAND', message: `Unknown command "${body.type}"` });
      return runCommand(draftId, role, body);
    }
    if (sub === 'reactions' && method === 'POST') {
      if (!EMOJI.has(body?.emoji)) return reply(400, { error: { code: 'INVALID', message: 'Unsupported emoji' } });
      const ok = await store.rateLimit(`react:${draftId}:${role.type}:${role.team ?? ''}:${bearer(headers)}`, 1000, 3, now());
      if (!ok) return reply(429, { error: { code: 'THROTTLED', message: 'Slow down' } });
      return reply(200, { ok: true }, { reaction: { emoji: body.emoji, t: new Date(now()).toISOString() } });
    }
    if (sub === 'login' && method === 'POST') {
      const ok = await store.rateLimit(`login:${draftId}:${req.clientId || bearer(headers)}`, LOGIN_WINDOW_MS, LOGIN_MAX, now());
      if (!ok) return reply(429, { error: { code: 'TOO_MANY_TRIES', message: 'Too many tries. Wait a few minutes and try again.' } });
      const pin = String(body?.pin ?? '');
      const rec = await store.getPins(draftId);
      const hit = PIN_RE.test(pin) ? PIN_ROLES.filter((k) => rec[k] && verifyPin(pin, rec[k]))[0] : null;
      if (!hit) return reply(401, { error: { code: 'BAD_PIN', message: 'That PIN did not work.' } });
      const session = hit === 'commissioner' ? { type: 'commissioner', key: hit } : { type: 'captain', team: hit, key: hit };
      const token = makeToken(), exp = now() + SESSION_MS;
      await store.putRoles(draftId, { [hashToken(token)]: { ...session, exp } });
      return reply(200, { token, role: { type: session.type, ...(session.team ? { team: session.team } : {}) }, expiresAt: new Date(exp).toISOString() });
    }
    if (sub === 'pins' && method === 'POST') {
      if (role.type !== 'commissioner') return reply(403, { error: { code: 'FORBIDDEN', message: 'Only the commissioner can change PINs' } });
      const target = body?.role, pin = String(body?.pin ?? '');
      if (!PIN_ROLES.includes(target) || !PIN_RE.test(pin)) return reply(400, { error: { code: 'INVALID', message: 'role must be blue, green or commissioner, and the PIN 4 to 8 digits' } });
      const rec = await store.getPins(draftId);
      if (PIN_ROLES.some((k) => k !== target && rec[k] && verifyPin(pin, rec[k]))) return reply(409, { error: { code: 'PIN_IN_USE', message: 'Another role already uses that PIN' } });
      await store.putPins(draftId, { [target]: hashPin(pin) });
      await store.revokeSessions(draftId, target, target === 'commissioner' ? hashToken(bearer(headers)) : undefined);
      return reply(200, { ok: true });
    }
    return reply(405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Not allowed' } });
  }

  return { handle, runCommand };
}
