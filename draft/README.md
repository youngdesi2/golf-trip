# Draft Night engine

Plain ES modules, no dependencies, no build step. Runs in Node (tests, Lambda) and in browsers.

```
engine/   snake order, data validation, the draft state machine (pure functions)
store/    storage interface + in-memory adapter (DynamoDB adapter comes next)
api/      transport-agnostic request handler, auth, room bootstrap
dev/      fake players for tests and rehearsals
test/     node:test suites
scripts/  simulate.js runs a whole draft locally
```

```
cd draft
npm test             # 21 tests
npm run simulate     # a full 18-pick draft in the terminal
```

Real player data (photos, handicaps) never goes in this repo. See `docs/DRAFT-SPEC.md`.
