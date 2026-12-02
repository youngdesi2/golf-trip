# Draft Night: spec v2

Supersedes v1 (the uploaded `SPEC.md`). Decisions from Desi are folded in. Status of each piece is marked **[built]**, **[next]** or **[later]**.
Branch: `draft-night`. The live site on `main` is untouched until we merge.

## 1. The vision
A live sports-style draft, run on Zoom with Desi sharing his screen, that makes the group say "WOW". The captains pick from their own devices. Every pick is an event: a siren and airhorn, a hard THUD as the player's name drops, their photo and profile card slamming onto the screen. It ends with a side-by-side roster reveal and a closing video montage that lands on a live countdown to the trip.

## 2. Decisions so far
| Topic | Decision |
|---|---|
| Who picks | The two captains, from their own devices. Snake, 9 rounds, 18 picks. Captains are not in the pool |
| Watching | Desi screen-shares the **broadcast layout** on Zoom. Others may also watch on phones |
| Files | Free to use many files. `index.html` stays the public site, the draft room is its own app |
| Data privacy | Player data lives in the **private backend**, not the public repo. Repo contains only fake fixtures |
| Rehearsals | As many as possible. Rehearsal mode with fake players is a first-class feature |
| Mr. Irrelevant | Yes. Pick 18 gets its own moment |
| Clock feel | Live clock with a heartbeat and red vignette pulse in the final 10 seconds |
| Draft report card | **No** |
| Closing | Roster reveal, then a short video montage, then a live countdown to the trip |
| Who picks first | Normally last year's winning captain, set directly by the commissioner (`setFirstPick`). The coin flip stays built in as the alternative |
| Pick clock | 60 seconds by default, configurable any time, plus a **"The pick is in"** button that stops the clock and goes straight to the reveal |
| Ratings | **None.** No 0 to 99 scores anywhere. Cards show facts and personality only |
| Missing players | We use fake names for testing until the real 6 are known |
| Backend | Not a concern for now. Focus is the screens, animations and sounds (the mockup) |

## 3. Run of show
1. **Lobby.** "Enter the draft" button (browsers block sound until a click). Live count of who is connected.
2. **Intro.** Hype video, then each captain's entrance (scene `blue-captain`, `green-captain`).
3. **Coin flip.** Blue calls heads, green calls tails. Decides who picks first (see 4).
4. **18 picks.** Each pick: on-the-clock banner, tap and confirm, then the reveal on every screen: silence, siren, airhorn, THUD as the name drops, photo slam, card with ratings counting up, card flies to the team board. Bigger sting for pick 1, the last pick of each round and pick 18.
5. **Mr. Irrelevant.** Pick 18 gets the fanfare nobody wants.
6. **Complete.** Scene `rosters`: both teams side by side, revealed one player at a time.
7. **Closing.** Scene `closing`: short video montage. Scene `countdown`: the live countdown to June 15, 2027 stays on screen.

Mockup status: lobby, intro video slot, both captain entrances, the face-off, and the who-picks-first scene (champion announcement or coin flip) are mocked in `draft/mock/cards.html` (tab "Lobby & intro"). Engine scenes for the intro stage: `video`, `blue-captain`, `green-captain`, `faceoff`. The coin flip stays built in as an alternative. Player photos can be loaded into the mock to see the cards with real faces.

Mockup status, continued: the roster reveal (captains first, then every pick in draft order, driven by the draft just run), the closing montage (placeholder cut of course names and players, or a loaded video) and the live countdown to the first tee are mocked in the "Roster & closing" tab. Engine scenes: `rosters`, `closing`, `countdown`. No draft grades, by decision.

Phones (mocked in the "Phones" tab): the spectator phone has the clock, a live 18-pick board, Teams and Pool tabs and reaction buttons that float on the big screen too. A captain phone adds a searchable, sortable pool, a details card for the selected player, a big confirm button (tap a player, then confirm), a My team tab and an auto-pick queue the captain can rank. Only the captain on the clock can pick. A commissioner-set Zoom-lag delay holds back the "pick is in" and the card reveal on phones so nobody sees a pick before the big screen. The roster reveal now shows both finished teams at once, since everyone just watched the draft live.

Every scene is controlled by the commissioner and synced from the server, so Zoom and phones play the same moment together.

## 4. Who picks first, and the coin flip
The commissioner can set who picks first directly (for example, last year's winning captain). The coin flip is the alternative. It decides which team gets pick 1. In a snake draft that team gets picks 1, 4, 5, 8, 9, 12, 13, 16, 17 and the other team gets 2, 3, 6, 7, 10, 11, 14, 15, 18. It is the one fair, random moment, and it is also a good bit of theater: two captains calling it live. Two policies are built in:
- `winner-chooses` (default): the winner decides to pick first or second. More drama, and a real strategic choice (first pick vs the back-to-back picks 2 and 3).
- `winner-picks-first`: the flip sets the order directly.

The server flips the coin, so it cannot be gamed from a browser.

## 5. Backend: recommendation
**AWS serverless, defined in code (SAM template).** You have the account, it never pauses, the data stays private, and it costs pennies.

| Piece | Service |
|---|---|
| Commands and reads | API Gateway HTTP API to Lambda (Node 22) |
| Live updates to every screen | API Gateway WebSocket API to Lambda, with a polling fallback every 2s |
| Draft state, events, players, roles | DynamoDB, one table, on-demand |
| Photos and videos | Private S3 bucket, short-lived signed URLs |
| Pre-warming | A scheduled ping during the event window (or one provisioned Lambda for that evening) |

Cost: Lambda has an always-free tier and API Gateway has a free tier for new accounts; at 20 viewers and a few hundred messages the bill should be pennies even without it. Check the AWS pricing page before relying on exact numbers.

The engine is plain JavaScript with **no AWS code in it**. AWS is a thin adapter, so a different backend (Cloudflare Durable Objects was the free alternative) would be a few hundred lines, not a rewrite.

**DynamoDB table** (partition key `PK`, sort key `SK`):
| PK | SK | Holds |
|---|---|---|
| `D#<draftId>` | `STATE` | the draft state and its `version`. Written with `ConditionExpression version = :expected` |
| `D#<draftId>` | `EVT#<seq>` | append-only event log |
| `D#<draftId>` | `PLAYER#<id>` | player profile (private) |
| `D#<draftId>` | `ROLE#<tokenHash>` | role for a secret link (hash only) |
| `D#<draftId>` | `CONN#<connectionId>` | WebSocket connection, with a TTL |

## 6. Data model **[built]**
All in `draft/engine/`. Players are referenced everywhere by stable slug id.
- **Profile** (`schema.js`): id, name, nickname, photo (storage key), handicapIndex, hometown, homeCourse, strengths, weakness, hotTake, walkUpSong, knownFor, quote, bio. No ratings. GHIN is optional, stored privately, and **never** returned unless `showGhin` is true. Missing fields render gracefully. The commissioner sees a "missing: photo, handicapIndex" list.
- **Draft state** (`draft.js`): status (setup, lobby, intro, coinflip, live, paused, complete), scene, firstPickTeam, order (18 slots), picks (append-only, with an `undone` flag), currentOverall, deadline (server time), remainingMs when paused, queues, flip. Rosters, who is on the clock and the available pool are all **derived**, never stored twice.
- **Events** (append-only): configure, stage, scene, coinflip, order, start, pick, pick-is-in, autopick, pause, resume, clock-reset, undo, queue, reset, complete. Each carries a sequence number, so a client that drops can catch up with `?after=<seq>`. Pick events include the sting type and an `mrIrrelevant` flag.

## 7. Rules enforced on the server **[built, 21 tests]**
- Only the captain of the team on the clock, or the commissioner, can pick. Only the commissioner pauses, undoes, skips, resets, flips and runs scenes.
- A pick must be for the current pick number, a pool player, not already drafted. Repeating a pick that already happened is a harmless no-op (double taps).
- Optimistic locking with retry: two simultaneous requests cannot both win a slot.
- The pick clock is server time. A 1.5s grace absorbs network lag. After that the server auto-picks: the captain's ranked queue first, then lowest handicap. Marked `auto` for the recap jokes. Any client can call `tick`, so no scheduler is needed, and the clock is also settled before every command.
- Undo removes only the latest pick and restores the clock. Reset returns to the lobby and keeps the history.
- Access (no accounts): the room link lets anyone watch and react. Each captain and the commissioner has a PIN of 4 to 8 digits (each different). Everyone gets the same room link and opens as a spectator. A captain taps "Captain sign-in" and gets one neutral keypad (no team name or color); the server finds the role from the PIN alone, and the page then turns into that team's board. There are no per-team sign-in screens or links. PINs are stored only as salted hashes, never in the repo. Sessions last 12 hours. Guessing is limited to 8 tries per 10 minutes per device. The commissioner can change a PIN at any time, which signs out everyone using the old one.

## 8. API **[built, transport-agnostic]**
Added: `POST /draft/:id/login` (a PIN returns a session token for that role) and `POST /draft/:id/pins` (commissioner changes a PIN).
All routes need `Authorization: Bearer <token>`.
- `GET /draft/:id`: current view with `serverNow`, on the clock, rosters, available players
- `GET /draft/:id/players`: player cards (commissioner also sees what is missing)
- `GET /draft/:id/events?after=<seq>`: event log
- `POST /draft/:id/commands`: `{ type, ... }` for the commands above
- `POST /draft/:id/reactions`: `{ emoji }`, throttled, broadcast only, never stored
WebSocket (**[next]**): client sends `subscribe` with its token; server pushes `{ type: 'state', draft }` and each new event. Clients estimate their offset from `serverNow` so every screen shows the same countdown.

## 9. Sound and visuals **[later]**
- **Synthesized audio in the browser** (Web Audio API): airhorn, siren, THUD, heartbeat, riser. No licensing, no files, tiny. Desi's own royalty-free files can override any of them.
- Zoom: share a Chrome tab with "Share tab audio" or Zoom's "Share sound", and tick "Optimize for video clip". The commissioner view shows these tips.
- **Spoiler lag:** a Zoom share runs a second or two behind the page. Phone viewers get a commissioner-set delay so they do not see a pick before the Zoom screen does.
- Video: intro, optional captain stingers, and `closing.mp4` live in private storage, not the repo. Keep each under about 50 MB.

## 10. Build phases
| Phase | What | Status |
|---|---|---|
| 0 | Audit, data structures, engine, storage interface, API contract, tests, local simulator | **done** |
| 1 | AWS layer: SAM template, DynamoDB adapter, Lambda handlers, WebSocket broadcast, seed script. Deploys from Desi's machine in about 10 minutes | next |
| 2 | Draft room front end: lobby, scenes, board, pick confirm, reveal sequence, clock with heartbeat. Broadcast and phone layouts | next |
| 3 | Sound design, coin flip and Mr. Irrelevant moments, roster reveal, closing scene with countdown | next |
| 4 | Rehearsal mode, fake rooms, connection resilience, a full dry run with the group | next |
| 5 | Integration: freeze the result into the public site's Rosters, matchups, cup and MVP (ids instead of names) | later |
| Parallel | Hype video, captain stingers, closing montage (Desi and Claude) | open |

## 11. Open questions
1. Card and reveal mockup (`draft/mock/cards.html`): which parts are right, which are too much, what is missing?
2. Auto-pick when the clock expires: lowest handicap (current), random, or captain's ranked list first (also built). OK?
3. Is a full reveal of about 12 seconds right for the early picks, with the shorter "quick" version for later rounds?
4. Which photos can the guys supply, and what should the placeholder look like until then?
5. Screens still to mock: lobby, captain entrances, coin flip / who-picks-first, draft board, roster reveal, closing and countdown.

## 12. To do later
- **Sound files (parked by Desi, pick up later).** Audition the Mixkit library in the Sound lab tab of the mockup, choose the winning file for each slot (name drops, big stab, crowd, build-up, club horn), and make those the defaults. Still missing: a real club / DJ "bew bew bew bew" airhorn recording (Mixkit has none; try Freesound with the CC0 filter or Pixabay, and check the license). Audio files stay out of the public repo (license), in private storage.
- Collect player photos (rough ones are fine to start).
- Confirm last year's winning captain picks first, and which captain that is.
- Decide what goes on the captain entrance cards.


## 13. Hands-off show (event-driven chain)

The show runs itself. It is not a clock schedule: each component runs until it reports done, sleeps a short built-in gap, then the next one starts.

Chain: lobby, intro video, blue captain, green captain, face-off, who picks first, **the draft** (ends when pick 18 lands, driven by the captains), dramatic pause, side-by-side rosters, closing montage, countdown to the trip.

Commissioner controls are minimal: **Hold** (freezes between components, or pauses the pick clock during the draft), **Continue**, **Skip** (jump to the next component; during the draft it makes the pick for the captain), **Speed** (0.5x to 4x, scales the gaps and pacing), **Stop**. A watchdog (`maxMs`) moves the chain on if a screen never reports done. Engine: `SHOW_SEQ`, `autopilot`, `sceneDone`, `skipScene`, `gotoScene`, `speed`, `extendSleep`. Mock: the conductor bar in `draft/mock/cards.html`.
