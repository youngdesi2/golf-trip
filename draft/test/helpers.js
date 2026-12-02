import { createMemoryStore } from '../store/memory.js';
import { createApi } from '../api/handlers.js';
import { bootstrapDraft } from '../api/bootstrap.js';
import { fakeSetup } from '../dev/fixtures.js';

/** A draft room with a controllable clock and coin, driven through the real API layer. */
export async function room({ rng = () => 0.2, start = 1_000_000, ...opts } = {}) {
  const store = createMemoryStore();
  const clock = { t: start };
  const setup = fakeSetup();
  const boot = await bootstrapDraft(store, { ...setup, now: clock.t, ...opts });
  const api = createApi({ store, now: () => clock.t, rng: () => rng() });
  const login = async (pin) => (await api.handle({ method: 'POST', path: '/draft/main/login', headers: { authorization: `Bearer ${boot.spectator}` }, body: { pin }, clientId: 'test-' + pin })).body.token;
  // the same four keys the tests have always used, now earned by signing in with each PIN
  const tokens = { spectator: boot.spectator, captainBlue: await login(boot.pins.blue), captainGreen: await login(boot.pins.green), commissioner: await login(boot.pins.commissioner) };
  const as = (token) => (path, method = 'GET', body, query) => api.handle({ method, path, headers: { authorization: `Bearer ${token}` }, body, query });
  const cmd = (token) => (body) => as(token)('/draft/main/commands', 'POST', body);
  return {
    store, api, clock, tokens, setup, pins: boot.pins, as, login,
    commish: cmd(tokens.commissioner), blue: cmd(tokens.captainBlue), green: cmd(tokens.captainGreen), spec: cmd(tokens.spectator),
    get: (token, path = '/draft/main') => as(token)(path),
    advance: (ms) => { clock.t += ms; },
    ids: setup.poolIds,
  };
}

/** Commissioner walks the show to the live draft with the given first-pick team. */
export async function goLive(r, first = 'blue') {
  await r.commish({ type: 'stage', to: 'lobby' });
  await r.commish({ type: 'stage', to: 'intro' });
  await r.commish({ type: 'stage', to: 'coinflip' });
  await r.commish({ type: 'flipCoin' });
  await r.commish({ type: 'chooseOrder', first });
  return r.commish({ type: 'start' });
}
