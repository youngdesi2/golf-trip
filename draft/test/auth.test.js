import test from 'node:test';
import assert from 'node:assert/strict';
import { room, goLive } from './helpers.js';
import { hashPin, verifyPin, randomPins, pinProblems } from '../api/auth.js';
import { createMemoryStore } from '../store/memory.js';
import { bootstrapDraft } from '../api/bootstrap.js';
import { fakeSetup } from '../dev/fixtures.js';

const post = (r, path, token, body, clientId = 'c1') => r.api.handle({ method: 'POST', path: `/draft/main/${path}`, headers: { authorization: `Bearer ${token}` }, body, clientId });
const code = (res) => res.body.error?.code;

test('a correct PIN signs in as that role, a wrong one does not', async () => {
  const r = await room();
  const bad = await post(r, 'login', r.tokens.spectator, { pin: '000000' });
  assert.equal(bad.status, 401); assert.equal(code(bad), 'BAD_PIN'); assert.equal(bad.body.token, undefined);
  const ok = await post(r, 'login', r.tokens.spectator, { pin: r.pins.blue });
  assert.equal(ok.status, 200); assert.deepEqual(ok.body.role, { type: 'captain', team: 'blue' });
  const commish = await post(r, 'login', r.tokens.spectator, { pin: r.pins.commissioner });
  assert.deepEqual(commish.body.role, { type: 'commissioner' });
  // the session token really carries only that role
  await goLive(r, 'blue');
  const as = (tok, body) => r.as(tok)('/draft/main/commands', 'POST', body);
  assert.equal(code(await as(ok.body.token, { type: 'pick', playerId: r.ids[0], overall: 1 })), undefined);
  assert.equal(code(await as(ok.body.token, { type: 'pause' })), 'FORBIDDEN', 'a captain is not the commissioner');
});

test('login needs the room link, and a PIN alone is not a token', async () => {
  const r = await room();
  assert.equal((await post(r, 'login', null, { pin: r.pins.blue })).status, 401);
  assert.equal((await r.api.handle({ method: 'GET', path: '/draft/main', headers: { authorization: `Bearer ${r.pins.blue}` } })).status, 401);
});

test('guessing is limited per client, and the limit resets', async () => {
  const r = await room();
  const results = [];
  for (let i = 0; i < 9; i++) results.push((await post(r, 'login', r.tokens.spectator, { pin: String(111110 + i) }, 'attacker')).status);
  assert.deepEqual(results.slice(0, 8), Array(8).fill(401));
  assert.equal(results[8], 429, 'ninth try in the window is refused');
  assert.equal((await post(r, 'login', r.tokens.spectator, { pin: r.pins.green }, 'attacker')).status, 429, 'even the right PIN waits');
  assert.equal((await post(r, 'login', r.tokens.spectator, { pin: r.pins.green }, 'someone-else')).status, 200, 'other people are not locked out');
  r.advance(10 * 60 * 1000 + 1);
  assert.equal((await post(r, 'login', r.tokens.spectator, { pin: r.pins.green }, 'attacker')).status, 200);
});

test('PINs are stored only as salted hashes', async () => {
  const r = await room();
  const stored = JSON.stringify(await r.store.getPins('main'));
  for (const pin of Object.values(r.pins)) assert.ok(!stored.includes(`"${pin}"`) && !stored.includes(pin));
  const a = hashPin('482913'), b = hashPin('482913');
  assert.notEqual(a.hash, b.hash, 'different salt each time');
  assert.ok(verifyPin('482913', a)); assert.ok(!verifyPin('482914', a)); assert.ok(!verifyPin('abc', a));
});

test('PIN rules: 4 to 8 digits, all different; random PINs are six digits and different', async () => {
  assert.ok(pinProblems({ blue: '1234', green: '1234', commissioner: '999999' }).length, 'duplicates refused');
  assert.ok(pinProblems({ blue: '12', green: '123456', commissioner: '999999' }).length, 'too short');
  assert.ok(pinProblems({ blue: 'abcd', green: '123456', commissioner: '999999' }).length, 'digits only');
  assert.deepEqual(pinProblems({ blue: '1234', green: '56789', commissioner: '99999999' }), []);
  const p = randomPins();
  assert.ok(Object.values(p).every((x) => /^\d{6}$/.test(x))); assert.equal(new Set(Object.values(p)).size, 3);
  await assert.rejects(() => bootstrapDraft(createMemoryStore(), { ...fakeSetup(), pins: { blue: '1111', green: '1111', commissioner: '2222' } }), /Invalid PINs/);
  const chosen = await bootstrapDraft(createMemoryStore(), { ...fakeSetup(), pins: { blue: '482913', green: '275160', commissioner: '908172' } });
  assert.equal(chosen.pins.blue, '482913');
});

test('the commissioner can change a captain PIN: the old PIN and old sessions stop working', async () => {
  const r = await room();
  assert.equal((await r.get(r.tokens.captainGreen)).status, 200);
  assert.equal(code(await post(r, 'pins', r.tokens.captainGreen, { role: 'green', pin: '135790' })), 'FORBIDDEN', 'captains cannot change PINs');
  assert.equal(code(await post(r, 'pins', r.tokens.commissioner, { role: 'green', pin: r.pins.blue })), 'PIN_IN_USE');
  assert.equal(code(await post(r, 'pins', r.tokens.commissioner, { role: 'green', pin: '12' })), 'INVALID');
  assert.equal((await post(r, 'pins', r.tokens.commissioner, { role: 'green', pin: '135790' })).status, 200);
  assert.equal((await r.get(r.tokens.captainGreen)).status, 401, 'the old session is signed out');
  assert.equal((await post(r, 'login', r.tokens.spectator, { pin: r.pins.green }, 'x1')).status, 401, 'the old PIN is dead');
  const fresh = await post(r, 'login', r.tokens.spectator, { pin: '135790' }, 'x2');
  assert.deepEqual(fresh.body.role, { type: 'captain', team: 'green' });
  assert.equal((await r.get(r.tokens.captainBlue)).status, 200, 'the other captain is untouched');
  assert.equal((await r.get(r.tokens.commissioner)).status, 200, 'the commissioner stays signed in');
});

test('sessions expire after 12 hours', async () => {
  const r = await room();
  r.advance(11 * 3600 * 1000); assert.equal((await r.get(r.tokens.captainBlue)).status, 200);
  r.advance(2 * 3600 * 1000); assert.equal((await r.get(r.tokens.captainBlue)).status, 401);
  assert.equal((await r.get(r.tokens.spectator)).status, 200, 'the room link does not expire');
  assert.equal((await post(r, 'login', r.tokens.spectator, { pin: r.pins.blue }, 'late')).status, 200, 'a captain just signs in again');
});

test('captains can sign in, scout and set their auto-pick queue before the draft starts', async () => {
  const r = await room();
  assert.equal((await r.get(r.tokens.spectator)).body.draft.status, 'setup', 'nothing has started');
  const blue = (await post(r, 'login', r.tokens.spectator, { pin: r.pins.blue }, 'early')).body.token;
  assert.ok(blue, 'signing in does not wait for the draft');
  assert.equal((await r.get(blue)).status, 200);
  assert.equal((await r.get(blue, '/draft/main/players')).status, 200);
  const queued = await r.as(blue)('/draft/main/commands', 'POST', { type: 'setQueue', playerIds: [r.ids[3], r.ids[1]] });
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  assert.equal(code(await r.as(blue)('/draft/main/commands', 'POST', { type: 'pick', playerId: r.ids[0], overall: 1 })), 'NOT_LIVE', 'but it cannot pick before the start');
});
