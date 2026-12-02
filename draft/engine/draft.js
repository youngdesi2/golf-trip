import { buildOrder, other, TEAMS } from './snake.js';

/**
 * Draft engine. Pure functions only: no clock, no randomness, no I/O of its own.
 * The caller passes the time and an rng in ctx, so every rule can be tested exactly.
 *
 *   applyCommand(state, command, ctx) -> { ok: true, state, events, noop? } | { ok: false, error: { code, message } }
 *
 *   ctx = { now: epoch ms, role: { type: 'spectator' | 'captain' | 'commissioner', team? }, rng, players: { [id]: profile } }
 *
 * The server decides. The browser never decides whether a pick is legal.
 */

export const STATUS = ['setup', 'lobby', 'intro', 'coinflip', 'live', 'paused', 'complete'];
/** Show scenes the commissioner triggers, so every screen plays the same moment together. */
export const SCENES = {
  intro: ['video', 'blue-captain', 'green-captain', 'faceoff'],
  coinflip: ['coin', 'order'],
  complete: ['pause', 'rosters', 'closing', 'countdown'],
};
/**
 * THE SHOW CHAIN (autopilot). The show is a list of separate components that run one after another.
 * It is event-driven, not clocked: a component runs until it SAYS it is finished (the `sceneDone` command,
 * sent by the screen that is playing it), then a short built-in sleep (`gapMs`), then the next one starts.
 * `maxMs` is only a watchdog so a closed screen can never stall the show forever.
 * The draft step finishes by itself when the 18th pick lands, and then the dramatic pause begins.
 */
export const SHOW_SEQ = [
  { key: 'lobby', status: 'lobby', scene: null, gapMs: 1500, maxMs: null },              // waits for showStart (or the optional startAt)
  { key: 'video', status: 'intro', scene: 'video', gapMs: 1200, maxMs: 180000 },
  { key: 'blue-captain', status: 'intro', scene: 'blue-captain', gapMs: 1500, maxMs: 40000 },
  { key: 'green-captain', status: 'intro', scene: 'green-captain', gapMs: 1500, maxMs: 40000 },
  { key: 'faceoff', status: 'intro', scene: 'faceoff', gapMs: 2000, maxMs: 40000 },
  { key: 'order', status: 'coinflip', scene: 'order', gapMs: 1500, maxMs: 60000 },
  { key: 'draft', status: 'live', scene: null, gapMs: 0, maxMs: null },                  // captains drive this one
  { key: 'pause', status: 'complete', scene: 'pause', gapMs: 1000, maxMs: 30000 },
  { key: 'rosters', status: 'complete', scene: 'rosters', gapMs: 2000, maxMs: 180000 },
  { key: 'closing', status: 'complete', scene: 'closing', gapMs: 1500, maxMs: 240000 },
  { key: 'countdown', status: 'complete', scene: 'countdown', gapMs: 0, maxMs: null },     // stays on screen
];
const stepIndex = (key) => SHOW_SEQ.findIndex((x) => x.key === key);
const newShow = () => ({ autopilot: false, speed: 1, startAt: null, firstPick: 'coin', sceneKey: null, phase: 'idle', sleepUntil: null, watchdogAt: null, held: false, remainingMs: null, doneWhileHeld: false });

const FORWARD = { setup: ['lobby'], lobby: ['intro', 'coinflip'], intro: ['coinflip'] };

const fail = (code, message) => ({ ok: false, error: { code, message } });

/* ---------- creation ---------- */

export function createDraft({ id = 'main', captains, poolIds, secondsPerPick = 60, graceMs = 1500,
  coinFlipPolicy = 'winner-chooses', autoPick = { rule: 'lowest-handicap' }, now = 0 } = {}) {
  if (!captains?.blue || !captains?.green || captains.blue === captains.green) throw new Error('two different captains are required');
  if (!Array.isArray(poolIds) || new Set(poolIds).size !== poolIds.length) throw new Error('poolIds must be a list of unique ids');
  if (poolIds.includes(captains.blue) || poolIds.includes(captains.green)) throw new Error('captains are not part of the pool');
  if (poolIds.length < 2 || poolIds.length % 2) throw new Error('the pool must have an even number of players');
  const t = new Date(now).toISOString();
  return {
    id, version: 0, eventSeq: 0, status: 'setup',
    teams: { blue: { captainId: captains.blue }, green: { captainId: captains.green } },
    poolIds: [...poolIds], secondsPerPick, graceMs, coinFlipPolicy, autoPick: { ...autoPick },
    queues: { blue: [], green: [] },
    flip: null, firstPickTeam: null, order: [], scene: null, show: newShow(),
    picks: [], currentOverall: null, deadline: null, remainingMs: null, clockLocked: false,
    createdAt: t, updatedAt: t,
  };
}

/* ---------- derived data (nothing below is stored) ---------- */

export const effectivePicks = (s) => s.picks.filter((p) => !p.undone);
export const draftedIds = (s) => new Set(effectivePicks(s).map((p) => p.playerId));
export const availableIds = (s) => { const d = draftedIds(s); return s.poolIds.filter((id) => !d.has(id)); };
export const slotFor = (s, overall) => s.order.find((o) => o.overall === overall) || null;

export function rosters(s) {
  const r = { blue: [s.teams.blue.captainId], green: [s.teams.green.captainId] };
  for (const p of effectivePicks(s)) r[p.team].push(p.playerId);
  return r;
}

/** Everything the screens need, computed from the stored state. */
export function getView(s, now = 0) {
  const slot = s.status === 'live' || s.status === 'paused' ? slotFor(s, s.currentOverall) : null;
  return {
    id: s.id, version: s.version, status: s.status, serverNow: now,
    secondsPerPick: s.secondsPerPick, graceMs: s.graceMs, coinFlipPolicy: s.coinFlipPolicy,
    captains: { blue: s.teams.blue.captainId, green: s.teams.green.captainId },
    flip: s.flip, firstPickTeam: s.firstPickTeam, scene: s.scene, show: s.show,
    order: s.order, picks: effectivePicks(s), totalPicks: s.order.length,
    currentOverall: s.currentOverall,
    onClock: slot && { ...slot, captainId: s.teams[slot.team].captainId },
    deadline: s.deadline, remainingMs: s.remainingMs, clockLocked: s.clockLocked,
    rosters: rosters(s), available: availableIds(s),
  };
}

/* ---------- auto-pick ---------- */

export function chooseAutoPick(s, team, players = {}, rng = Math.random) {
  const avail = availableIds(s);
  if (!avail.length) return null;
  const queued = (s.queues[team] || []).find((id) => avail.includes(id));
  if (queued) return { playerId: queued, via: 'queue' };
  if (s.autoPick?.rule === 'random') return { playerId: avail[Math.floor(rng() * avail.length)], via: 'random' };
  const hcp = (id) => (Number.isFinite(players[id]?.handicapIndex) ? players[id].handicapIndex : Infinity);
  const sorted = [...avail].sort((a, b) => {
    const d = hcp(a) - hcp(b);
    return d === 0 || Number.isNaN(d) ? (a < b ? -1 : 1) : d;
  });
  return { playerId: sorted[0], via: 'lowest-handicap' };
}

/* ---------- commands ---------- */

export function applyCommand(prev, cmd, ctx) {
  const { now, role = { type: 'spectator' }, rng = Math.random, players = {} } = ctx;
  const handler = HANDLERS[cmd?.type];
  if (!handler) return fail('UNKNOWN_COMMAND', `Unknown command "${cmd?.type}"`);
  const s = structuredClone(prev);
  const events = [];
  const label = role.type === 'captain' ? `captain-${role.team}` : role.type;
  const emit = (type, data = {}) => events.push({ seq: ++s.eventSeq, t: new Date(now).toISOString(), type, by: label, data });
  const res = handler({ s, cmd, role, now, rng, players, emit });
  if (res && res.ok === false) return res;
  if (res && res.noop) return { ok: true, state: prev, events: [], noop: true };
  s.version = prev.version + 1;
  s.updatedAt = new Date(now).toISOString();
  return { ok: true, state: s, events };
}

const isCommish = (role) => role.type === 'commissioner';
const captainTeam = (role) => (role.type === 'captain' ? role.team : null);
const clockMs = (s) => s.secondsPerPick * 1000;

function setOrder(s, first, emit) {
  s.firstPickTeam = first;
  s.order = buildOrder(first, s.poolIds.length / 2);
  emit('order', { firstPickTeam: first, order: s.order });
}

function recordPick(c, team, playerId, { auto, by, via }) {
  const { s, now, emit } = c;
  const overall = s.currentOverall;
  const slot = slotFor(s, overall);
  const seq = s.picks.length + 1;
  s.picks.push({ seq, overall, round: slot.round, team, playerId, madeAt: new Date(now).toISOString(), auto, by, undone: false });
  const last = s.order.length;
  const roundEnd = slot.overall % 2 === 0;
  const sting = overall === last ? 'irrelevant' : overall === 1 ? 'first' : roundEnd ? 'roundEnd' : 'normal';
  emit(auto ? 'autopick' : 'pick', {
    overall, round: slot.round, team, playerId, auto, by, via: via ?? null, sting,
    mrIrrelevant: overall === last,
    rosterSize: rosters(s)[team].length,
  });
  if (effectivePicks(s).length >= last) {
    s.status = 'complete'; s.currentOverall = null; s.deadline = null; s.remainingMs = null; s.clockLocked = false;
    emit('complete', { picks: effectivePicks(s).length });
    if (s.show.autopilot && s.show.sceneKey === 'draft') enterStep(c, 'pause');
  } else {
    s.currentOverall = overall + 1;
    s.deadline = now + clockMs(s);
    s.remainingMs = null;
    s.clockLocked = false;
  }
}

function autoPickNow(c, by) {
  const { s, players, rng } = c;
  const slot = slotFor(s, s.currentOverall);
  const choice = chooseAutoPick(s, slot.team, players, rng);
  if (!choice) return fail('NO_PLAYERS_LEFT', 'The pool is empty');
  recordPick(c, slot.team, choice.playerId, { auto: true, by, via: choice.via });
}

/* ----- the show chain machinery ----- */
function sleepAfter(c, key) {
  const { s, now, emit } = c, sh = s.show, step = SHOW_SEQ[stepIndex(key)];
  if (sh.held) { sh.doneWhileHeld = true; return; }      // finished while held: the sleep starts when released
  sh.phase = 'sleeping'; sh.sleepUntil = now + Math.round((step.gapMs || 0) / sh.speed); sh.watchdogAt = null;
  emit('show-done', { step: key });
}
function enterStep(c, key) {
  const { s, now, rng, emit } = c, sh = s.show, step = SHOW_SEQ[stepIndex(key)];
  sh.sceneKey = key; sh.phase = 'running'; sh.sleepUntil = null; sh.doneWhileHeld = false; sh.remainingMs = null;
  sh.watchdogAt = step.maxMs ? now + Math.round(step.maxMs / Math.max(sh.speed, 1)) : null;
  s.status = step.status; s.scene = step.scene;
  if (key === 'order' && !s.firstPickTeam) {                // decide who picks first: the preset, or an automatic coin flip
    if (sh.firstPick === 'blue' || sh.firstPick === 'green') setOrder(s, sh.firstPick, emit);
    else {
      const result = rng() < 0.5 ? 'heads' : 'tails', winner = result === 'heads' ? 'blue' : 'green';
      s.flip = { result, winner, calls: { blue: 'heads', green: 'tails' } }; emit('coinflip', { ...s.flip, policy: 'autopilot' });
      setOrder(s, winner, emit); s.scene = 'coin';
    }
  }
  if (key === 'draft') {                                    // the clock starts and the captains take over
    s.currentOverall = 1; s.deadline = now + clockMs(s); s.remainingMs = null; s.clockLocked = false;
    emit('start', { firstPickTeam: s.firstPickTeam, totalPicks: s.order.length });
  }
  emit('show', { step: key, scene: s.scene, status: s.status });
}
/** Moves the chain along if anything is due. Called from tick, so it needs no scheduler. */
function advanceShow(c) {
  const { s, now } = c, sh = s.show;
  if (!sh.autopilot || sh.held || !sh.sceneKey) return false;
  const i = stepIndex(sh.sceneKey); if (i < 0 || i >= SHOW_SEQ.length - 1) return false;
  if (sh.phase === 'running') {
    if (sh.sceneKey === 'lobby') { if (sh.startAt != null && now >= sh.startAt) { sleepAfter(c, 'lobby'); return true; } return false; }
    if (sh.sceneKey === 'draft') return false;
    if (sh.watchdogAt != null && now >= sh.watchdogAt) { c.emit('show-timeout', { step: sh.sceneKey }); sleepAfter(c, sh.sceneKey); return true; }
    return false;
  }
  if (sh.phase === 'sleeping' && now >= sh.sleepUntil) { enterStep(c, SHOW_SEQ[i + 1].key); return true; }
  return false;
}

const HANDLERS = {
  /** Commissioner. Pool, captains and flip policy lock once the draft leaves the lobby. Clock settings can change any time. */
  configure({ s, cmd, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can change settings');
    const locked = !['setup', 'lobby'].includes(s.status);
    const structural = ['poolIds', 'captains', 'coinFlipPolicy'].some((k) => cmd[k] !== undefined);
    if (locked && structural) return fail('BAD_STATE', 'Pool, captains and flip policy are locked once the draft starts');
    if (cmd.secondsPerPick !== undefined) {
      if (!Number.isInteger(cmd.secondsPerPick) || cmd.secondsPerPick < 5 || cmd.secondsPerPick > 600) return fail('INVALID', 'secondsPerPick must be 5 to 600');
      s.secondsPerPick = cmd.secondsPerPick;
    }
    if (cmd.graceMs !== undefined) s.graceMs = Math.max(0, Math.min(10000, cmd.graceMs | 0));
    if (cmd.autoPick !== undefined) {
      if (!['lowest-handicap', 'random'].includes(cmd.autoPick?.rule)) return fail('INVALID', 'autoPick.rule must be "lowest-handicap" or "random"');
      s.autoPick = { rule: cmd.autoPick.rule };
    }
    if (cmd.coinFlipPolicy !== undefined) {
      if (!['winner-chooses', 'winner-picks-first'].includes(cmd.coinFlipPolicy)) return fail('INVALID', 'unknown coinFlipPolicy');
      s.coinFlipPolicy = cmd.coinFlipPolicy;
    }
    if (cmd.captains !== undefined) {
      if (!cmd.captains?.blue || !cmd.captains?.green || cmd.captains.blue === cmd.captains.green) return fail('INVALID', 'two different captains are required');
      s.teams.blue.captainId = cmd.captains.blue; s.teams.green.captainId = cmd.captains.green;
    }
    if (cmd.poolIds !== undefined) {
      const ids = cmd.poolIds;
      if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.length < 2 || ids.length % 2) return fail('INVALID', 'poolIds must be an even-sized list of unique ids');
      s.poolIds = [...ids];
    }
    if (s.poolIds.includes(s.teams.blue.captainId) || s.poolIds.includes(s.teams.green.captainId)) return fail('INVALID', 'captains are not part of the pool');
    emit('configure', { secondsPerPick: s.secondsPerPick, poolSize: s.poolIds.length, coinFlipPolicy: s.coinFlipPolicy, autoPick: s.autoPick });
  },

  /** Commissioner moves the show forward: setup, lobby, intro, coinflip. */
  stage({ s, cmd, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can run the show');
    if (!(FORWARD[s.status] || []).includes(cmd.to)) return fail('BAD_STATE', `Cannot go from ${s.status} to ${cmd.to}`);
    s.status = cmd.to; s.scene = null;
    emit('stage', { to: cmd.to });
  },

  /** Commissioner triggers a scene for the current stage. Every connected screen follows. */
  scene({ s, cmd, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can run the show');
    if (!(SCENES[s.status] || []).includes(cmd.name)) return fail('BAD_STATE', `No scene "${cmd.name}" during ${s.status}`);
    s.scene = cmd.name;
    emit('scene', { name: cmd.name });
  },

  /** Commissioner. Blue calls heads, green calls tails. The server flips, so it cannot be gamed from a browser. */
  flipCoin({ s, role, rng, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can flip the coin');
    if (s.status !== 'coinflip') return fail('BAD_STATE', 'The coin flip happens at the coinflip stage');
    if (s.flip) return fail('ALREADY_FLIPPED', 'The coin has already been flipped');
    const result = rng() < 0.5 ? 'heads' : 'tails';
    const winner = result === 'heads' ? 'blue' : 'green';
    s.flip = { result, winner, calls: { blue: 'heads', green: 'tails' } };
    emit('coinflip', { ...s.flip, policy: s.coinFlipPolicy });
    if (s.coinFlipPolicy === 'winner-picks-first') setOrder(s, winner, emit);
  },

  /** The flip winner's captain (or the commissioner for them) chooses who picks first. */
  chooseOrder({ s, cmd, role, emit }) {
    if (s.status !== 'coinflip' || !s.flip) return fail('BAD_STATE', 'Flip the coin first');
    if (s.coinFlipPolicy !== 'winner-chooses') return fail('BAD_STATE', 'This draft sets the order automatically');
    if (s.firstPickTeam) return fail('ALREADY_SET', 'The order is already set');
    if (!isCommish(role) && captainTeam(role) !== s.flip.winner) return fail('FORBIDDEN', 'Only the coin flip winner chooses');
    if (!TEAMS.includes(cmd.first)) return fail('INVALID', 'first must be "blue" or "green"');
    setOrder(s, cmd.first, emit);
  },

  /** Commissioner sets who picks first directly, with no coin flip (for example, last year's winning captain). */
  setFirstPick({ s, cmd, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can set the pick order');
    if (s.status !== 'coinflip') return fail('BAD_STATE', 'Set the order at the coinflip stage');
    if (s.firstPickTeam) return fail('ALREADY_SET', 'The order is already set');
    if (!TEAMS.includes(cmd.team)) return fail('INVALID', 'team must be "blue" or "green"');
    setOrder(s, cmd.team, emit);
  },

  /**
   * "The pick is in." The captain on the clock (or the commissioner) calls it. The clock stops and cannot
   * auto-pick, every screen goes to the suspense beat, and the pick itself follows as normal.
   */
  pickIsIn({ s, role, now, emit }) {
    if (s.status !== 'live') return fail('NOT_LIVE', 'Nothing is on the clock');
    const slot = slotFor(s, s.currentOverall);
    if (!isCommish(role) && captainTeam(role) !== slot.team) return fail('NOT_YOUR_TURN', `It is ${slot.team}'s pick`);
    if (s.clockLocked) return { noop: true };
    s.remainingMs = Math.max(0, s.deadline - now); s.deadline = null; s.clockLocked = true;
    emit('pick-is-in', { overall: slot.overall, team: slot.team, remainingMs: s.remainingMs });
  },

  start({ s, role, now, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can start the draft');
    if (s.status !== 'coinflip' || !s.firstPickTeam) return fail('BAD_STATE', 'Set the pick order first');
    s.status = 'live'; s.currentOverall = 1; s.deadline = now + clockMs(s); s.remainingMs = null;
    emit('start', { firstPickTeam: s.firstPickTeam, totalPicks: s.order.length });
  },

  /**
   * Captain on the clock (or the commissioner). Idempotent: repeating a pick that already happened does nothing.
   * cmd = { playerId, overall }. overall is the pick number the client believes is on the clock.
   */
  pick(c) {
    const { s, cmd, role } = c;
    if (['setup', 'lobby', 'intro', 'coinflip'].includes(s.status)) return fail('NOT_LIVE', 'The draft has not started');
    if (cmd.overall != null && cmd.overall !== s.currentOverall) {
      const done = effectivePicks(s).find((p) => p.overall === cmd.overall);
      const sameActor = isCommish(role) || (done && captainTeam(role) === done.team);
      if (done && done.playerId === cmd.playerId && sameActor) return { noop: true };
      return fail('STALE_PICK', `Pick ${cmd.overall} is no longer on the clock`);
    }
    if (s.status === 'complete') return fail('DRAFT_COMPLETE', 'The draft is over');
    if (s.status === 'paused') return fail('PAUSED', 'The draft is paused');
    if (s.status !== 'live') return fail('NOT_LIVE', 'The draft has not started');
    const slot = slotFor(s, s.currentOverall);
    if (!isCommish(role) && captainTeam(role) !== slot.team) return fail('NOT_YOUR_TURN', `It is ${slot.team}'s pick`);
    if (!s.poolIds.includes(cmd.playerId)) return fail('NOT_IN_POOL', 'That player is not in the draft pool');
    if (draftedIds(s).has(cmd.playerId)) return fail('ALREADY_DRAFTED', 'That player has already been drafted');
    recordPick(c, slot.team, cmd.playerId, { auto: false, by: isCommish(role) ? 'commissioner' : 'captain' });
  },

  /** Anyone may call it. Moves the show chain along and settles an expired pick clock. Idempotent, needs no scheduler. */
  tick(c) {
    const { s, now } = c;
    let changed = false;
    for (let i = 0; i < 12 && advanceShow(c); i++) changed = true;      // catches up if nobody called for a while
    if (s.status === 'live' && s.deadline != null && !s.clockLocked && now >= s.deadline + s.graceMs) { const r = autoPickNow(c, 'timer'); if (r && r.ok === false) return r; changed = true; }
    return changed ? undefined : { noop: true };
  },

  /** Commissioner: spends the clock now by making the auto-pick for the team on the clock. */
  skip(c) {
    if (!isCommish(c.role)) return fail('FORBIDDEN', 'Only the commissioner can skip');
    if (!['live', 'paused'].includes(c.s.status)) return fail('NOT_LIVE', 'Nothing is on the clock');
    return autoPickNow(c, 'commissioner-skip');
  },

  pause({ s, role, now, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can pause');
    if (s.status !== 'live' && s.show.autopilot && s.show.sceneKey && s.show.sceneKey !== 'countdown') {
      // between components the show is simply held. The component that is playing finishes naturally, then nothing new starts.
      const sh = s.show; if (sh.held) return { noop: true };
      sh.held = true; sh.remainingMs = sh.phase === 'sleeping' ? Math.max(0, sh.sleepUntil - now) : null;
      emit('pause', { scope: 'show', step: sh.sceneKey }); return;
    }
    if (s.status !== 'live') return fail('BAD_STATE', 'The draft is not live');
    if (!s.clockLocked) s.remainingMs = Math.max(0, s.deadline - now);
    s.deadline = null; s.status = 'paused';
    emit('pause', { remainingMs: s.remainingMs });
  },

  resume({ s, role, now, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can resume');
    if (s.show.held) {
      const sh = s.show; sh.held = false;
      if (sh.phase === 'sleeping') sh.sleepUntil = now + (sh.remainingMs ?? 0);
      else if (sh.doneWhileHeld) { sh.doneWhileHeld = false; const st = SHOW_SEQ[stepIndex(sh.sceneKey)]; sh.phase = 'sleeping'; sh.sleepUntil = now + Math.round((st.gapMs || 0) / sh.speed); }
      sh.remainingMs = null; emit('resume', { scope: 'show', step: sh.sceneKey }); return;
    }
    if (s.status !== 'paused') return fail('BAD_STATE', 'The draft is not paused');
    if (!s.clockLocked) { s.deadline = now + s.remainingMs; s.remainingMs = null; }
    s.status = 'live';
    emit('resume', {});
  },

  /** Commissioner: restart the current pick clock. */
  resetClock({ s, role, now, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can reset the clock');
    if (!['live', 'paused'].includes(s.status)) return fail('NOT_LIVE', 'Nothing is on the clock');
    s.clockLocked = false;
    if (s.status === 'live') { s.deadline = now + clockMs(s); s.remainingMs = null; } else s.remainingMs = clockMs(s);
    emit('clock-reset', {});
  },

  /** Undo removes only the latest pick (history is kept, flagged undone) and restores the clock. */
  undo({ s, role, now, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can undo');
    const last = [...effectivePicks(s)].pop();
    if (!last || !['live', 'paused', 'complete'].includes(s.status)) return fail('NOTHING_TO_UNDO', 'There is no pick to undo');
    last.undone = true; s.clockLocked = false;
    s.currentOverall = last.overall;
    if (s.status === 'complete') { s.status = 'live'; s.scene = null; if (s.show.autopilot) { s.show.sceneKey = 'draft'; s.show.phase = 'running'; s.show.sleepUntil = null; s.show.watchdogAt = null; s.show.held = false; } }
    if (s.status === 'live') { s.deadline = now + clockMs(s); s.remainingMs = null; } else s.remainingMs = clockMs(s);
    emit('undo', { overall: last.overall, playerId: last.playerId, team: last.team });
  },

  /** Commissioner turns the self-running show on or off. Optional: startAt (epoch ms), firstPick ('blue' | 'green' | 'coin'), speed. */
  autopilot({ s, cmd, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can run the show');
    if (cmd.on === false) { s.show.autopilot = false; s.show.held = false; emit('autopilot', { on: false }); return; }
    if (!['setup', 'lobby'].includes(s.status)) return fail('BAD_STATE', 'Autopilot starts from the lobby');
    if (cmd.firstPick !== undefined && !['blue', 'green', 'coin'].includes(cmd.firstPick)) return fail('INVALID', 'firstPick must be "blue", "green" or "coin"');
    if (cmd.speed !== undefined && !(cmd.speed >= 0.25 && cmd.speed <= 4)) return fail('INVALID', 'speed must be 0.25 to 4');
    if (cmd.startAt != null && !Number.isFinite(cmd.startAt)) return fail('INVALID', 'startAt must be a time in milliseconds');
    s.show = { ...newShow(), autopilot: true, speed: cmd.speed ?? 1, startAt: cmd.startAt ?? null, firstPick: cmd.firstPick ?? 'coin', sceneKey: 'lobby', phase: 'running' };
    s.status = 'lobby'; s.scene = null;
    emit('autopilot', { on: true, startAt: s.show.startAt, firstPick: s.show.firstPick, speed: s.show.speed });
  },

  /** The screen playing a component reports that it finished. This is the "interrupt" that starts the sleep and then the next component. */
  sceneDone(c) {
    const { s, cmd, role } = c;
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the playing screen (signed in as commissioner) can report a scene finished');
    const sh = s.show; if (!sh.autopilot || cmd.key !== sh.sceneKey || sh.phase !== 'running' || ['lobby', 'draft', 'countdown'].includes(sh.sceneKey)) return { noop: true };
    sleepAfter(c, sh.sceneKey);
  },

  /** Start the show now instead of waiting for startAt. */
  showStart(c) {
    const { s, role } = c; if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can start the show');
    if (!s.show.autopilot || s.show.sceneKey !== 'lobby' || s.show.phase !== 'running') return fail('BAD_STATE', 'The show is not waiting in the lobby');
    s.show.held = false; sleepAfter(c, 'lobby'); s.show.sleepUntil = c.now;
  },

  /** Cut the current component short: its sleep is skipped and the next one starts. */
  skipScene(c) {
    const { s, role } = c; if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can skip');
    const sh = s.show; if (!sh.autopilot || !sh.sceneKey) return fail('BAD_STATE', 'Autopilot is off');
    if (['draft', 'countdown'].includes(sh.sceneKey)) return fail('BAD_STATE', sh.sceneKey === 'draft' ? 'The captains drive the draft. Use skip on the pick clock.' : 'That is the last scene');
    sh.held = false; enterStep(c, SHOW_SEQ[stepIndex(sh.sceneKey) + 1].key);
  },

  /** Jump to any scene in the current phase. */
  gotoScene(c) {
    const { s, cmd, role } = c; if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can jump');
    const sh = s.show; if (!sh.autopilot) return fail('BAD_STATE', 'Autopilot is off');
    const target = SHOW_SEQ.find((x) => x.key === cmd.key); if (!target || target.key === 'draft') return fail('INVALID', 'Unknown or unavailable scene');
    const post = s.status === 'complete', targetPost = ['pause', 'rosters', 'closing', 'countdown'].includes(target.key);
    if (post !== targetPost) return fail('BAD_STATE', post ? 'The draft is over: only the finale scenes are available' : 'The draft has not finished: only the opening scenes are available');
    sh.held = false; enterStep(c, target.key);
  },

  /** Faster or slower. Scales the sleeps between components (and, on the screens, the animations). */
  speed({ s, cmd, role, now, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can change the speed');
    if (!(cmd.x >= 0.25 && cmd.x <= 4)) return fail('INVALID', 'speed must be 0.25 to 4');
    const sh = s.show, old = sh.speed; sh.speed = cmd.x;
    if (sh.phase === 'sleeping' && !sh.held) sh.sleepUntil = now + Math.round((sh.sleepUntil - now) * old / cmd.x);
    if (sh.held && sh.remainingMs != null) sh.remainingMs = Math.round(sh.remainingMs * old / cmd.x);
    emit('speed', { x: cmd.x });
  },

  /** Lengthen the sleep before the next component (to slow things down). */
  extendSleep({ s, cmd, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can change the pace');
    const ms = Math.min(300000, Math.max(0, cmd.ms | 0)), sh = s.show;
    if (!sh.autopilot || sh.phase !== 'sleeping') return fail('BAD_STATE', 'There is no sleep to extend right now');
    if (sh.held) sh.remainingMs = (sh.remainingMs ?? 0) + ms; else sh.sleepUntil += ms;
    emit('extend', { ms });
  },

  /** Captains rank players for their own auto-picks. The commissioner can set either team's list. */
  setQueue({ s, cmd, role, emit }) {
    const team = isCommish(role) ? cmd.team : captainTeam(role);
    if (!TEAMS.includes(team)) return fail('FORBIDDEN', 'Only a captain or the commissioner can set a queue');
    if (!isCommish(role) && cmd.team && cmd.team !== team) return fail('FORBIDDEN', 'You can only set your own queue');
    const ids = Array.isArray(cmd.playerIds) ? cmd.playerIds : null;
    if (!ids || ids.some((id) => !s.poolIds.includes(id))) return fail('INVALID', 'playerIds must be pool players');
    s.queues[team] = [...new Set(ids)];
    emit('queue', { team, size: s.queues[team].length });
  },

  /** Commissioner: back to the lobby for another take. All picks stay in history, flagged undone. */
  reset({ s, role, emit }) {
    if (!isCommish(role)) return fail('FORBIDDEN', 'Only the commissioner can reset');
    for (const p of s.picks) p.undone = true;
    s.show = { ...newShow(), autopilot: s.show.autopilot, speed: s.show.speed, firstPick: s.show.firstPick, sceneKey: s.show.autopilot ? 'lobby' : null, phase: s.show.autopilot ? 'running' : 'idle' };
    s.status = 'lobby'; s.scene = null; s.flip = null; s.firstPickTeam = null; s.order = [];
    s.currentOverall = null; s.deadline = null; s.remainingMs = null; s.clockLocked = false; s.queues = { blue: [], green: [] };
    emit('reset', {});
  },
};

export const COMMANDS = Object.keys(HANDLERS);
export { other };
