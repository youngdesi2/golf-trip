import test from 'node:test';
import assert from 'node:assert/strict';
import { room, goLive } from './helpers.js';
import { VersionConflict } from '../store/errors.js';

const ok = (res, msg) => assert.equal(res.status, 200, msg ?? JSON.stringify(res.body));
const code = (res) => res.body.error?.code;

test('full show flow: stages, coin flip, order, start', async () => {
  const r = await room();
  ok(await r.commish({ type: 'stage', to: 'lobby' }));
  assert.equal(code(await r.commish({ type: 'stage', to: 'live' })), 'BAD_STATE', 'cannot skip ahead');
  ok(await r.commish({ type: 'stage', to: 'intro' }));
  ok(await r.commish({ type: 'stage', to: 'coinflip' }));
  assert.equal(code(await r.commish({ type: 'start' })), 'BAD_STATE', 'order not set yet');
  const flip = await r.commish({ type: 'flipCoin' });
  ok(flip);
  assert.deepEqual(flip.body.draft.flip, { result: 'heads', winner: 'blue', calls: { blue: 'heads', green: 'tails' } });
  assert.equal(code(await r.commish({ type: 'flipCoin' })), 'ALREADY_FLIPPED');
  assert.equal(code(await r.green({ type: 'chooseOrder', first: 'green' })), 'FORBIDDEN', 'only the winner chooses');
  ok(await r.blue({ type: 'chooseOrder', first: 'green' }), 'winner may choose to go second');
  const start = await r.commish({ type: 'start' });
  ok(start);
  assert.equal(start.body.draft.status, 'live');
  assert.equal(start.body.draft.onClock.team, 'green');
  assert.equal(start.body.draft.onClock.overall, 1);
});

test('winner-picks-first policy sets the order from the flip', async () => {
  const r = await room({ coinFlipPolicy: 'winner-picks-first', rng: () => 0.9 });
  for (const to of ['lobby', 'coinflip']) await r.commish({ type: 'stage', to });
  const flip = await r.commish({ type: 'flipCoin' });
  assert.equal(flip.body.draft.firstPickTeam, 'green');
  assert.equal(code(await r.commish({ type: 'chooseOrder', first: 'blue' })), 'BAD_STATE');
});

test('simulated 18-pick draft with every bad case from the spec', async () => {
  const r = await room();
  ok(await goLive(r, 'blue'));
  const [p1, p2, p3] = r.ids;

  // wrong team, spectator, unknown player
  assert.equal(code(await r.green({ type: 'pick', playerId: p1, overall: 1 })), 'NOT_YOUR_TURN');
  assert.equal(code(await r.spec({ type: 'pick', playerId: p1, overall: 1 })), 'NOT_YOUR_TURN');
  assert.equal(code(await r.blue({ type: 'pick', playerId: 'nobody', overall: 1 })), 'NOT_IN_POOL');

  // pick 1, then a double submit of the same pick does nothing and is not an error
  const first = await r.blue({ type: 'pick', playerId: p1, overall: 1 });
  ok(first);
  assert.equal(first.body.events.length, 1);
  assert.equal(first.body.events[0].data.sting, 'first');
  const dup = await r.blue({ type: 'pick', playerId: p1, overall: 1 });
  ok(dup);
  assert.equal(dup.body.events.length, 0, 'double tap changes nothing');
  assert.equal(dup.body.draft.picks.length, 1);

  // same slot but a different player is a stale pick, and an already drafted player is refused
  assert.equal(code(await r.blue({ type: 'pick', playerId: p2, overall: 1 })), 'STALE_PICK');
  assert.equal(code(await r.green({ type: 'pick', playerId: p1, overall: 2 })), 'ALREADY_DRAFTED');

  // pick 2, then undo it and the clock comes back
  ok(await r.green({ type: 'pick', playerId: p2, overall: 2 }));
  const undo = await r.commish({ type: 'undo' });
  ok(undo);
  assert.equal(undo.body.draft.picks.length, 1);
  assert.equal(undo.body.draft.onClock.overall, 2);
  assert.equal(code(await r.blue({ type: 'undo' })), 'FORBIDDEN');

  // timer expiry: nothing happens inside the grace window, then the clock auto-picks the lowest handicap
  const before = r.clock.t;
  r.advance(60_000 + 500);
  ok(await r.spec({ type: 'tick' }));
  assert.equal((await r.get(r.tokens.spectator)).body.draft.picks.length, 1, 'inside grace: no auto-pick yet');
  r.advance(1_500);
  const tick = await r.spec({ type: 'tick' });
  ok(tick);
  const auto = tick.body.draft.picks.at(-1);
  assert.equal(auto.auto, true);
  assert.equal(auto.overall, 2);
  const lowest = [...r.setup.players].filter((p) => r.ids.includes(p.id) && p.id !== p1).sort((a, b) => a.handicapIndex - b.handicapIndex)[0];
  assert.equal(auto.playerId, lowest.id, 'auto-pick is the lowest handicap available');
  assert.ok(r.clock.t > before);

  // finish the draft with the commissioner picking for whoever is on the clock
  let view = (await r.get(r.tokens.spectator)).body.draft;
  while (view.status === 'live') {
    const avail = view.available[0];
    const res = await r.commish({ type: 'pick', playerId: avail, overall: view.onClock.overall });
    ok(res);
    view = res.body.draft;
  }
  assert.equal(view.status, 'complete');
  assert.equal(view.picks.length, 18);
  assert.equal(view.rosters.blue.length, 10);
  assert.equal(view.rosters.green.length, 10);
  assert.equal(new Set(view.picks.map((p) => p.playerId)).size, 18, 'nobody is drafted twice');
  assert.equal(view.onClock, null);

  // pick 18 is Mr. Irrelevant, and belongs to the team that did not pick first
  const events = (await r.get(r.tokens.spectator, '/draft/main/events')).body.events;
  const lastPick = events.filter((e) => e.type === 'pick' || e.type === 'autopick').at(-1);
  assert.equal(lastPick.data.overall, 18);
  assert.equal(lastPick.data.mrIrrelevant, true);
  assert.equal(lastPick.data.sting, 'irrelevant');
  assert.equal(lastPick.data.team, 'green');
  assert.ok(events.some((e) => e.type === 'complete'));

  // undo after the end reopens the draft; picks are still blocked while complete
  assert.equal(code(await r.blue({ type: 'pick', playerId: p3, overall: 19 })), 'STALE_PICK');
  const reopened = await r.commish({ type: 'undo' });
  ok(reopened);
  assert.equal(reopened.body.draft.status, 'live');
  assert.equal(reopened.body.draft.onClock.overall, 18);
});

test('a late pick after the clock expired loses to the auto-pick', async () => {
  const r = await room();
  await goLive(r, 'blue');
  r.advance(60_000 + 1_600);
  const late = await r.blue({ type: 'pick', playerId: r.ids[5], overall: 1 });
  assert.equal(code(late), 'STALE_PICK');
  assert.equal(late.body.draft.picks.length, 1, 'the expired clock was settled with an auto-pick first');
  assert.equal(late.body.draft.picks[0].auto, true);
  assert.equal(late.body.draft.onClock.overall, 2);
});

test('pause stores the remaining time and resume restores it', async () => {
  const r = await room();
  await goLive(r);
  r.advance(20_000);
  const paused = await r.commish({ type: 'pause' });
  ok(paused);
  assert.equal(paused.body.draft.remainingMs, 40_000);
  assert.equal(paused.body.draft.deadline, null);
  assert.equal(code(await r.blue({ type: 'pick', playerId: r.ids[0], overall: 1 })), 'PAUSED');
  r.advance(5 * 60_000);
  assert.equal((await r.spec({ type: 'tick' })).body.draft.picks.length, 0, 'a paused clock never expires');
  const resumed = await r.commish({ type: 'resume' });
  assert.equal(resumed.body.draft.deadline, r.clock.t + 40_000);
});

test('captain queue is used for auto-picks before the handicap rule', async () => {
  const r = await room();
  await goLive(r, 'blue');
  const wanted = r.ids[10];
  ok(await r.blue({ type: 'setQueue', playerIds: [wanted] }));
  assert.equal(code(await r.green({ type: 'setQueue', team: 'blue', playerIds: [wanted] })), 'FORBIDDEN', 'only your own queue');
  r.advance(62_000);
  const res = await r.spec({ type: 'tick' });
  assert.equal(res.body.draft.picks[0].playerId, wanted);
});

test('commissioner skip spends the clock, reset returns to the lobby and keeps history', async () => {
  const r = await room();
  await goLive(r);
  const skip = await r.commish({ type: 'skip' });
  ok(skip);
  assert.equal(skip.body.draft.picks[0].auto, true);
  const reset = await r.commish({ type: 'reset' });
  assert.equal(reset.body.draft.status, 'lobby');
  assert.equal(reset.body.draft.picks.length, 0);
  assert.equal((await r.store.getDraft('main')).picks.length, 1, 'history is kept, flagged undone');
  assert.equal((await r.store.getDraft('main')).picks[0].undone, true);
});

test('settings: clock can change live, pool is locked once live', async () => {
  const r = await room();
  await goLive(r);
  ok(await r.commish({ type: 'configure', secondsPerPick: 90 }));
  assert.equal(code(await r.commish({ type: 'configure', secondsPerPick: 1 })), 'INVALID');
  assert.equal(code(await r.commish({ type: 'configure', poolIds: r.ids.slice(0, 4) })), 'BAD_STATE');
  assert.equal(code(await r.blue({ type: 'configure', secondsPerPick: 30 })), 'FORBIDDEN');
});

test('auth: no token or a bad token is refused, spectators cannot command', async () => {
  const r = await room();
  assert.equal((await r.api.handle({ method: 'GET', path: '/draft/main', headers: {} })).status, 401);
  assert.equal((await r.get('wrong-token')).status, 401);
  assert.equal(code(await r.spec({ type: 'stage', to: 'lobby' })), 'FORBIDDEN');
  assert.equal(code(await r.commish({ type: 'bogus' })), 'UNKNOWN_COMMAND');
  assert.equal((await r.get(r.tokens.spectator, '/draft/nope')).status, 401, 'tokens are scoped to their draft');
});

test('concurrent writers: a version conflict is retried and never double-applies', async () => {
  const r = await room();
  await goLive(r);
  const realPut = r.store.putDraft;
  let conflicts = 0;
  r.store.putDraft = async (...args) => { if (conflicts++ < 2) throw new VersionConflict(); return realPut(...args); };
  const res = await r.blue({ type: 'pick', playerId: r.ids[0], overall: 1 });
  ok(res);
  assert.equal(res.body.draft.picks.length, 1);
  r.store.putDraft = async () => { throw new VersionConflict(); };
  assert.equal((await r.commish({ type: 'pick', playerId: r.ids[1], overall: 2 })).status, 503, 'gives up cleanly after retries');
});

test('two simultaneous picks for the same slot: exactly one wins', async () => {
  const r = await room();
  await goLive(r);
  const [a, b] = await Promise.all([
    r.blue({ type: 'pick', playerId: r.ids[0], overall: 1 }),
    r.commish({ type: 'pick', playerId: r.ids[1], overall: 1 }),
  ]);
  const wins = [a, b].filter((x) => x.status === 200 && x.body.events.length === 1).length;
  assert.equal(wins, 1);
  assert.equal((await r.store.getDraft('main')).picks.filter((p) => !p.undone).length, 1);
});

test('reactions are throttled and never stored', async () => {
  const r = await room();
  const send = () => r.api.handle({ method: 'POST', path: '/draft/main/reactions', headers: { authorization: `Bearer ${r.tokens.spectator}` }, body: { emoji: '🔥' } });
  const results = [await send(), await send(), await send(), await send()];
  assert.deepEqual(results.map((x) => x.status), [200, 200, 200, 429]);
  assert.ok(results[0].broadcast.reaction);
  assert.equal((await r.store.listEvents('main')).length, 0);
  const bad = await r.api.handle({ method: 'POST', path: '/draft/main/reactions', headers: { authorization: `Bearer ${r.tokens.spectator}` }, body: { emoji: 'x' } });
  assert.equal(bad.status, 400);
});

test('scenes: commissioner-only, and only the ones that belong to the current stage', async () => {
  const r = await room();
  await r.commish({ type: 'stage', to: 'lobby' });
  assert.equal(code(await r.commish({ type: 'scene', name: 'video' })), 'BAD_STATE', 'no scenes in the lobby');
  await r.commish({ type: 'stage', to: 'intro' });
  const s1 = await r.commish({ type: 'scene', name: 'blue-captain' });
  assert.equal(s1.body.draft.scene, 'blue-captain');
  assert.equal(code(await r.blue({ type: 'scene', name: 'video' })), 'FORBIDDEN');
  assert.equal(code(await r.commish({ type: 'scene', name: 'closing' })), 'BAD_STATE', 'closing only after the draft');
  assert.equal((await r.commish({ type: 'scene', name: 'faceoff' })).body.draft.scene, 'faceoff');
  const next = await r.commish({ type: 'stage', to: 'coinflip' });
  assert.equal(next.body.draft.scene, null, 'a new stage clears the scene');

  await goLive(r);
  while ((await r.get(r.tokens.spectator)).body.draft.status === 'live') {
    const v = (await r.get(r.tokens.spectator)).body.draft;
    await r.commish({ type: 'pick', playerId: v.available[0], overall: v.onClock.overall });
  }
  for (const name of ['rosters', 'closing', 'countdown']) assert.equal((await r.commish({ type: 'scene', name })).body.draft.scene, name);
});

test('"the pick is in": the clock stops, nothing auto-picks, the pick lands normally', async () => {
  const r = await room();
  await goLive(r, 'blue');
  r.advance(15_000);
  assert.equal(code(await r.green({ type: 'pickIsIn' })), 'NOT_YOUR_TURN');
  assert.equal(code(await r.spec({ type: 'pickIsIn' })), 'NOT_YOUR_TURN');
  const locked = await r.blue({ type: 'pickIsIn' });
  ok(locked);
  assert.equal(locked.body.draft.clockLocked, true);
  assert.equal(locked.body.draft.deadline, null);
  assert.equal(locked.body.draft.remainingMs, 45_000);
  assert.equal(locked.body.events[0].type, 'pick-is-in');
  assert.equal((await r.blue({ type: 'pickIsIn' })).body.events.length, 0, 'calling it twice is harmless');
  r.advance(10 * 60_000);
  assert.equal((await r.spec({ type: 'tick' })).body.draft.picks.length, 0, 'a locked clock never auto-picks');
  const pick = await r.blue({ type: 'pick', playerId: r.ids[4], overall: 1 });
  ok(pick);
  assert.equal(pick.body.draft.clockLocked, false);
  assert.ok(pick.body.draft.deadline, 'the next pick has a fresh clock');
});

test('locked clock survives pause and resume, and undo unlocks it', async () => {
  const r = await room();
  await goLive(r);
  await r.commish({ type: 'pickIsIn' });
  ok(await r.commish({ type: 'pause' }));
  const resumed = await r.commish({ type: 'resume' });
  assert.equal(resumed.body.draft.clockLocked, true);
  assert.equal(resumed.body.draft.deadline, null);
  ok(await r.commish({ type: 'pick', playerId: r.ids[0], overall: 1 }));
  await r.green({ type: 'pickIsIn' });
  const undo = await r.commish({ type: 'undo' });
  assert.equal(undo.body.draft.clockLocked, false);
  assert.ok(undo.body.draft.deadline);
});

test('commissioner can set who picks first with no coin flip', async () => {
  const r = await room();
  await r.commish({ type: 'stage', to: 'lobby' });
  await r.commish({ type: 'stage', to: 'coinflip' });
  assert.equal(code(await r.blue({ type: 'setFirstPick', team: 'blue' })), 'FORBIDDEN');
  assert.equal(code(await r.commish({ type: 'setFirstPick', team: 'red' })), 'INVALID');
  const set = await r.commish({ type: 'setFirstPick', team: 'green' });
  assert.equal(set.body.draft.firstPickTeam, 'green');
  assert.equal(set.body.draft.flip, null);
  assert.equal(code(await r.commish({ type: 'setFirstPick', team: 'blue' })), 'ALREADY_SET');
  const live = await r.commish({ type: 'start' });
  assert.equal(live.body.draft.onClock.team, 'green');
});
