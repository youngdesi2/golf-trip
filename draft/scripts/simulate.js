/**
 * Runs a complete 18-pick draft locally against the in-memory store and prints the board.
 * No cloud account needed:  npm run simulate  (optionally:  npm run simulate -- green)
 */
import { createMemoryStore } from '../store/memory.js';
import { createApi } from '../api/handlers.js';
import { bootstrapDraft } from '../api/bootstrap.js';
import { fakeSetup } from '../dev/fixtures.js';

const first = process.argv[2] === 'green' ? 'green' : 'blue';
const store = createMemoryStore();
const setup = fakeSetup();
const clock = { t: Date.now() };
const boot = await bootstrapDraft(store, { ...setup, now: clock.t });
const api = createApi({ store, now: () => clock.t, rng: () => 0.2 });
const signIn = async (pin) => (await api.handle({ method: 'POST', path: '/draft/main/login', headers: { authorization: `Bearer ${boot.spectator}` }, body: { pin }, clientId: 'sim' })).body.token;
const tokens = { commissioner: await signIn(boot.pins.commissioner) };
const send = (token) => async (body) => (await api.handle({ method: 'POST', path: '/draft/main/commands', headers: { authorization: `Bearer ${token}` }, body })).body;
const commish = send(tokens.commissioner);
const byId = Object.fromEntries(setup.players.map((p) => [p.id, p]));

for (const to of ['lobby', 'intro', 'coinflip']) await commish({ type: 'stage', to });
const flip = (await commish({ type: 'flipCoin' })).draft.flip;
console.log(`Coin: ${flip.result}. ${flip.winner} wins the flip and chooses to pick ${first}.`);
await commish({ type: 'chooseOrder', first });
let draft = (await commish({ type: 'start' })).draft;

while (draft.status === 'live') {
  const pick = draft.available[(draft.currentOverall * 7) % draft.available.length];
  clock.t += 12_000;
  const res = await commish({ type: 'pick', playerId: pick, overall: draft.currentOverall });
  draft = res.draft;
  const e = res.events[0];
  const tag = e.data.mrIrrelevant ? '  <- Mr. Irrelevant' : e.data.sting === 'first' ? '  <- first overall' : '';
  console.log(`#${String(e.data.overall).padStart(2)} R${e.data.round} ${e.data.team.padEnd(5)} ${byId[e.data.playerId].name}${tag}`);
}
console.log('\nFinal rosters');
for (const team of ['blue', 'green']) console.log(`${team.toUpperCase()}: ${draft.rosters[team].map((id) => byId[id].name).join(', ')}`);
