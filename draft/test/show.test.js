import test from 'node:test';
import assert from 'node:assert/strict';
import { room } from './helpers.js';
import { SHOW_SEQ } from '../engine/draft.js';

const code = (res) => res.body.error?.code;
const ok = (res, m) => assert.equal(res.status, 200, m ?? JSON.stringify(res.body));
const view = async (r) => (await r.get(r.tokens.spectator)).body.draft;
const step = async (r) => (await view(r)).show.sceneKey;
const gap = (key) => SHOW_SEQ.find((x) => x.key === key).gapMs;

/** The playing screen reports a component finished, then we let its built-in sleep run out. */
async function finish(r, key) {
  ok(await r.commish({ type: 'sceneDone', key }));
  r.advance(gap(key) + 1);
  ok(await r.spec({ type: 'tick' }));
}

test('the chain is event-driven: a component runs until it says it is done, then a sleep, then the next', async () => {
  const r = await room({ firstPick: undefined });
  ok(await r.commish({ type: 'autopilot', on: true, firstPick: 'green' }));
  assert.equal(await step(r), 'lobby');
  r.advance(60 * 60 * 1000); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'lobby', 'no clock moves it: it waits for the start');
  ok(await r.commish({ type: 'showStart' })); ok(await r.spec({ type: 'tick' }));
  assert.equal(await step(r), 'video');
  r.advance(5 * 60 * 1000 - 1); await r.spec({ type: 'tick' });
  r.advance(gap('video') + 1); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'blue-captain', 'only the long watchdog (then the normal sleep) moved the video on');
  // from here every component finishes on its own signal
  for (const key of ['blue-captain', 'green-captain', 'faceoff']) { assert.equal(await step(r), key); await finish(r, key); }
  const v = await view(r);
  assert.equal(v.show.sceneKey, 'order'); assert.equal(v.status, 'coinflip'); assert.equal(v.firstPickTeam, 'green', 'the preset decided it');
  await finish(r, 'order');
  const live = await view(r);
  assert.equal(live.show.sceneKey, 'draft'); assert.equal(live.status, 'live'); assert.equal(live.onClock.team, 'green'); assert.ok(live.deadline, 'the pick clock started by itself');
});

test('a component finishing is idempotent, and only the right one counts', async () => {
  const r = await room();
  await r.commish({ type: 'autopilot', on: true }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  assert.equal((await r.commish({ type: 'sceneDone', key: 'faceoff' })).body.events.length, 0, 'the wrong component is ignored');
  assert.equal((await r.commish({ type: 'sceneDone', key: 'video' })).body.events.length, 1);
  assert.equal((await r.commish({ type: 'sceneDone', key: 'video' })).body.events.length, 0, 'a second report changes nothing');
  assert.equal(code(await r.blue({ type: 'sceneDone', key: 'video' })), 'FORBIDDEN');
});

test('the whole show runs itself: captains pick, then dramatic pause, rosters, closing, countdown', async () => {
  const r = await room();
  await r.commish({ type: 'autopilot', on: true, firstPick: 'blue' }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  for (const key of ['video', 'blue-captain', 'green-captain', 'faceoff', 'order']) await finish(r, key);
  let v = await view(r);
  while (v.status === 'live') {
    v = (await r.commish({ type: 'pick', playerId: v.available[0], overall: v.onClock.overall })).body.draft;
  }
  assert.equal(v.status, 'complete'); assert.equal(v.show.sceneKey, 'pause', 'the last pick starts the dramatic pause by itself');
  assert.equal(v.scene, 'pause');
  for (const key of ['pause', 'rosters', 'closing']) { assert.equal(await step(r), key); await finish(r, key); }
  v = await view(r);
  assert.equal(v.show.sceneKey, 'countdown'); assert.equal(v.scene, 'countdown');
  r.advance(24 * 3600 * 1000); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'countdown', 'the countdown stays on screen');
});

test('a screen that never reports is covered by the watchdog', async () => {
  const r = await room();
  await r.commish({ type: 'autopilot', on: true }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  r.advance(180001); await r.spec({ type: 'tick' }); // video watchdog
  r.advance(2000); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'blue-captain');
  const events = (await r.get(r.tokens.spectator, '/draft/main/events')).body.events;
  assert.ok(events.some((e) => e.type === 'show-timeout'));
});

test('holding the show stops the chain between components, nothing is cut off', async () => {
  const r = await room();
  await r.commish({ type: 'autopilot', on: true }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  await r.commish({ type: 'sceneDone', key: 'video' });           // video ends, its sleep begins
  ok(await r.commish({ type: 'pause' }));
  r.advance(10 * 60 * 1000); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'video', 'held: the sleep does not run out');
  ok(await r.commish({ type: 'resume' })); r.advance(gap('video') - 1); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'video', 'the remaining sleep is honoured');
  r.advance(2); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'blue-captain');
  // a component that finishes while the show is held waits, and its sleep starts on release
  ok(await r.commish({ type: 'pause' })); await r.commish({ type: 'sceneDone', key: 'blue-captain' });
  r.advance(60000); await r.spec({ type: 'tick' }); assert.equal(await step(r), 'blue-captain');
  ok(await r.commish({ type: 'resume' })); r.advance(gap('blue-captain') + 1); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'green-captain');
});

test('skip, extend, jump and speed', async () => {
  const r = await room();
  await r.commish({ type: 'autopilot', on: true }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  ok(await r.commish({ type: 'skipScene' })); assert.equal(await step(r), 'blue-captain', 'skip cuts the component short');
  await r.commish({ type: 'sceneDone', key: 'blue-captain' });
  ok(await r.commish({ type: 'extendSleep', ms: 10000 }));
  r.advance(gap('blue-captain') + 1); await r.spec({ type: 'tick' }); assert.equal(await step(r), 'blue-captain', 'a longer sleep');
  r.advance(10000); await r.spec({ type: 'tick' }); assert.equal(await step(r), 'green-captain');
  ok(await r.commish({ type: 'speed', x: 2 })); await r.commish({ type: 'sceneDone', key: 'green-captain' });
  r.advance(gap('green-captain') / 2 + 1); await r.spec({ type: 'tick' }); assert.equal(await step(r), 'faceoff', 'twice as fast: half the sleep');
  assert.equal(code(await r.commish({ type: 'speed', x: 9 })), 'INVALID');
  assert.equal(code(await r.commish({ type: 'gotoScene', key: 'rosters' })), 'BAD_STATE', 'cannot jump to the finale before the draft is done');
  ok(await r.commish({ type: 'gotoScene', key: 'blue-captain' })); assert.equal(await step(r), 'blue-captain');
  assert.equal(code(await r.blue({ type: 'skipScene' })), 'FORBIDDEN');
});

test('the captains drive the draft: skipScene is refused there, and undo after the end returns to it', async () => {
  const r = await room();
  await r.commish({ type: 'autopilot', on: true, firstPick: 'blue' }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  for (const key of ['video', 'blue-captain', 'green-captain', 'faceoff', 'order']) await finish(r, key);
  assert.equal(code(await r.commish({ type: 'skipScene' })), 'BAD_STATE');
  let v = await view(r);
  while (v.status === 'live') v = (await r.commish({ type: 'pick', playerId: v.available[0], overall: v.onClock.overall })).body.draft;
  assert.equal(v.show.sceneKey, 'pause');
  const back = (await r.commish({ type: 'undo' })).body.draft;
  assert.equal(back.status, 'live'); assert.equal(back.show.sceneKey, 'draft'); assert.equal(back.scene, null);
});

test('coin flip preset: the server flips and the scene becomes "coin"', async () => {
  const r = await room({ rng: () => 0.9 });
  await r.commish({ type: 'autopilot', on: true, firstPick: 'coin' }); await r.commish({ type: 'showStart' }); await r.spec({ type: 'tick' });
  for (const key of ['video', 'blue-captain', 'green-captain', 'faceoff']) await finish(r, key);
  const v = await view(r);
  assert.equal(v.show.sceneKey, 'order'); assert.equal(v.scene, 'coin'); assert.equal(v.flip.winner, 'green'); assert.equal(v.firstPickTeam, 'green');
});

test('optional startAt begins the show with no one pressing anything; a late tick catches up', async () => {
  const r = await room();
  const startAt = r.clock.t + 10 * 60 * 1000;
  await r.commish({ type: 'autopilot', on: true, startAt, firstPick: 'blue' });
  r.advance(9 * 60 * 1000); await r.spec({ type: 'tick' }); assert.equal(await step(r), 'lobby');
  r.advance(2 * 60 * 1000 + 5000); await r.spec({ type: 'tick' });
  r.advance(gap('lobby') + 1); await r.spec({ type: 'tick' });
  assert.equal(await step(r), 'video', 'it began by itself at the start time');
  assert.equal(code(await r.commish({ type: 'autopilot', on: true })), 'BAD_STATE', 'cannot restart autopilot mid-show');
});
