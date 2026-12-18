# SELO-3 Recommendation Watcher — Software Development Lifecycle

| | |
| --- | --- |
| **System** | Cerebra PDM (SELO-3 Process View) × the SELO-3 Recommendation Watcher (Playwright, TypeScript, Node 20) × the closed-loop service (webhook) |
| **Audience** | Engineering team (developers, reviewers, whoever operates the watcher) |
| **Status** | **Stage 0 (spec) written 18 Dec 2026**, waiting for the owner's review. No code yet |
| **Repository** | `close_loop/selo`, not under git yet (SRW-P9) |
| **Companion doc** | [`FLOWS.md`](FLOWS.md) — the flows and requirements in plain language |
| **Last updated** | 2026-12-18 |

Cerebra's SELO-3 Process View shows the line's closed-loop recommendations, for example *"Inhibit operator from starting next …"* (OC 135165). The page polls Cerebra with `getData?url=/assetMonitoring/…` requests. The watcher is a Playwright process that keeps that page open in its own browser. It reads a copy of each answer, picks out the watched recommendations and compares each one with the last one seen. When one changes, it writes an event to a JSONL log and the console, and POSTs it to the closed-loop service's webhook. **It only reads:** it never clicks, types, or sends a request of its own to Cerebra, and it does not act on a recommendation.

This document records what is required, what was decided and why, how it will be built and verified, and what is still open. IDs are prefixed `SRW-` so they are never confused with the line name (SELO-3) or other projects' numbers.

**Data rule:** no Cerebra address, cookies, tokens, webhook address or webhook token in this repository's tracked files. They live in the git-ignored `.env` and `.auth/`. Examples use made-up values, apart from the recommendation label the owner gave.

---

## 1. Lifecycle overview

Each stage is a setting (`SRW_MODE`), so moving forward or back needs no code change.

| Stage | Mode | What happens | Done when | Status |
| --- | --- | --- | --- | --- |
| 0 · Spec | — | This document and the flows, reviewed by the owner | Both approved | Written 18 Dec; review pending |
| 1 · Discover | `discover` | The project, the sign-in (`npm run login`) and discover mode. The watcher saves every getData answer from the Process View to `data/raw/`, as received | The endpoint and field that carry the live recommendation are found; how often the page asks for them is measured; a change seen on screen is found in the saved answers; answers saved as test fixtures (SRW-P2) | Planned |
| 2 · Log only | `log` | Extract, compare and events. Events go to `events.jsonl` and the console only | Unit and replay tests pass on the fixtures; one shift live next to the screen, with every change seen and nothing extra | Planned |
| 3 · Webhook | `webhook` | Events are also POSTed to the closed-loop service, in order, with retries and a failed-events file | Contract test against a local echo server, then against the real receiver | Planned |
| 4 · Always on | `webhook`, without a window, under pm2 | The stale-data reload, the session alert, restarts without repeats | 7 days live with no missed or repeated change, and the owner signs off | Planned |

---

## 2. Requirements

### 2.1 Functional

| ID | Requirement | Stage | Status |
| --- | --- | --- | --- |
| SRW-FR-1 | The watcher opens `CEREBRA_URL` (the SELO-3 Process View) in its own Chromium and **keeps it open, around the clock**. The page's own polling brings the data. The only page actions are opening and reloading | 1 | Planned |
| SRW-FR-2 | **Sign-in:** `npm run login` opens a visible browser on the Process View. An engineer signs in with Microsoft and MFA. The watcher waits until the Process View has loaded (a matching getData answer), keeps the browser profile in `PROFILE_DIR` and closes. Later runs reuse the profile without a window (SRW-E1) | 1 | Planned |
| SRW-FR-3 | **Read:** every response whose path ends in `/getData`, whose `url` query value is one of `watch.json` `endpoints`, with a 2xx status and a JSON body, is read once. All frames and pop-ups count (SRW-E2) | 1 | Planned |
| SRW-FR-4 | **Extract:** every entry of every `operatingCharacteristics` object in the answer, at any depth, becomes a snapshot: the OC id (the entry's key), `deviceName`, `deviceDesc`, and the compared fields (§4.2) | 2 | Planned |
| SRW-FR-5 | **Watch list:** `watch.ocIds` and/or `watch.namePattern` (a pattern on `deviceName`). Both empty means every OC. Other OCs are dropped | 2 | Planned |
| SRW-FR-6 | **Change:** when a compared field of a watched OC differs from its last snapshot for the same key (`<endpoint>#<ocId>`), one `recommendation_changed` with `changes` (old and new for each field that differs), `previous` and `current` | 2 | Planned |
| SRW-FR-7 | **First sight:** `recommendation_initial` when a key is not in the state yet. `EMIT_INITIAL=false` keeps the snapshot without an event | 2 | Planned |
| SRW-FR-8 | **No repeats after a restart:** the last snapshot and change number of each key are kept in `data/state.json`. After a restart, the first answer is compared with the saved state, so a change made while the watcher was down is sent once, and nothing else is sent again | 2 | Planned |
| SRW-FR-9 | **Log:** every event is appended to `data/events.jsonl` as one JSON line, and printed as one console line | 2 | Planned |
| SRW-FR-10 | **Webhook:** in `webhook` mode, every event is POSTed to `WEBHOOK_URL` in order, one at a time (§4.4). It is retried after 1 s, 5 s and 30 s. After that it goes to `data/webhook_failed.jsonl` and the sender moves on. `npm run resend` sends that file again | 3 | Planned |
| SRW-FR-11 | **Sign-in ended:** if the page is on the Microsoft sign-in page (`login.microsoftonline.com`) at the start or later, the watcher writes `session_expired` and gives the webhook up to 30 s to send it. Then it stops with exit code 2 | 2 | Planned |
| SRW-FR-12 | **Stale data:** if no watched recommendation has been read for `STALE_AFTER_SEC` (120 s), the page is reloaded. If there is still none `STALE_AFTER_SEC` later, it writes `data_stale` (once) and keeps reloading every `STALE_AFTER_SEC`. The next watched recommendation read writes `data_resumed` | 2 | Planned |
| SRW-FR-13 | **Discover:** `SRW_MODE=discover` (`npm run discover`) saves each getData answer under `/assetMonitoring/` (all of them, not only the watched endpoints) to `data/raw/<time>_<endpoint>.json`, as received. It makes no events | 1 | Planned |
| SRW-FR-14 | **Replay:** `npm run replay -- <folder>` sends saved answers through extract, compare and the log, in file order, with its own data folder, without a browser and without the webhook | 2 | Planned |
| SRW-FR-15 | **Watcher events:** `watcher_started` when watching begins (with the mode), and `watcher_stopped` on a clean stop (SIGINT, SIGTERM, exit 2), with the reason | 2 | Planned |

### 2.2 Non-functional

| ID | Requirement | How it is met or measured |
| --- | --- | --- |
| SRW-NFR-1 **Read only** | Never clicks, types or changes anything in Cerebra | No `page.click`, `fill`, `route` or own requests in the code. The only page actions are `goto(CEREBRA_URL)` and `reload()`. A code-review check before stage 4 |
| SRW-NFR-2 **Quick** | The event is written within 5 s of the answer that shows the change | Extract and compare are in memory, and the log append comes first (§4.3). The total delay is the page's own polling time + under 5 s. The polling time is measured in stage 1 |
| SRW-NFR-3 **Once** | The same change always has the same `eventId`, in the log and at the webhook | `eventId` is made from the key and its change number (SRW-E8). The receiver drops a repeated `eventId` |
| SRW-NFR-4 **Nothing missed while running** | Every watched answer is compared | One listener on the browser context. Known limit: a change that comes and goes between two of the page's requests can't be seen |
| SRW-NFR-5 **The webhook never holds up reading** | A slow or dead receiver does not delay extract, compare or the log | The sender runs on its own from `events.jsonl` (SRW-E7) |
| SRW-NFR-6 **Secrets stay local** | The browser profile, `.env` and saved answers are never committed, logged or passed on | `.gitignore`. Only response bodies are read, never headers or cookies. The token is never printed, even in a bad-settings message |
| SRW-NFR-7 **No extra load on Cerebra** | The same traffic as one engineer with the Process View open | One page. No requests of its own (SRW-E3) |
| SRW-NFR-8 **Recovers by itself** | Stuck page, crash or restart need no person. Only an ended sign-in does | Reload rule (SRW-FR-12), pm2 restart on exit 1, resume from `state.json`, exit 2 on an ended sign-in (SRW-E9) |
| SRW-NFR-9 **Tested rules** | Each rule has a test that fails when the rule is broken | Unit tests on real answers from stage 1, replay tests, and a mutation check before stages 3 and 4 |
| SRW-NFR-10 **Traceable** | Every event and every error has a time and a reason | `events.jsonl` (UTC ISO times) and the pm2 log. Skipped answers are logged at most once a minute per endpoint |

---

## 3. Decision record

### 3.1 Product decisions

| ID | Date | Decision | By |
| --- | --- | --- | --- |
| SRW-D1 | 18 Dec | The data comes from the **getData HTTP polling** the Process View already does. The page's socket.io traffic is not used | Owner |
| SRW-D2 | 18 Dec | **Microsoft SSO + MFA, signed in once by hand.** The watcher reuses the sign-in | Owner |
| SRW-D3 | 18 Dec | Events go to a **JSONL log + the console + an HTTP webhook** | Owner |
| SRW-D4 | 18 Dec | **TypeScript on Node 20**, with Playwright | Owner |
| SRW-D5 | 18 Dec | **The SDLC and the flows are written and approved before any code**, in the same form as the earlier projects | Owner |
| SRW-D6 | 18 Dec | **The watcher only reports.** Acting on a recommendation belongs to the closed-loop service, with its own documents | Owner (approved plan) |

### 3.2 Engineering decisions

| ID | Decision | Why | Alternative rejected |
| --- | --- | --- | --- |
| SRW-E1 | **A persistent browser profile** (`launchPersistentContext(PROFILE_DIR)`) | Cerebra's sign-in may keep its tokens in `sessionStorage` (the MSAL default), which a saved storage state doesn't hold. The profile keeps Microsoft's sign-in cookies, so the page can sign in again by itself on each start | `storageState` saved to a JSON file (would need a new sign-in on every start if the tokens are in `sessionStorage`) |
| SRW-E2 | **One listener on the browser context** (`context.on('response')`) | Sees answers from every page, frame and pop-up. Reading a copy changes nothing in the page's traffic | `page.on('response')` (misses pop-ups and new pages); `page.route()` (sits in the page's traffic, so a bug in it could change or block what the page receives) |
| SRW-E3 | **Read the page's traffic, never call getData ourselves** | The page keeps doing its own sign-in, token refresh and request format. Cerebra sees one normal user. Nothing breaks if Cerebra changes how it signs requests | Calling getData directly with the captured cookies (faster, but it copies the page's auth and request format, and adds load) |
| SRW-E4 | **Compare per OC and per field**, with a compare list and an ignore list | Only meaningful changes make events. A change in how a value is shown, or in another OC, does not | A hash of the whole answer (every cosmetic or unrelated change would be an event) |
| SRW-E5 | **The state is on disk** (`data/state.json`, written to a temp file then renamed) | A restart neither repeats old changes nor misses one made while down (SRW-FR-8) | State in memory only |
| SRW-E6 | **Each stage is a setting** (`SRW_MODE` = `discover`, `log`, `webhook`) | Forward or back without a code change, as Power Guard's `GUARD_MODE` does | Separate scripts per stage |
| SRW-E7 | **The log file is the webhook's outbox.** The sender reads `events.jsonl` in order from a saved position (`data/webhook-position.json`). On the first start in `webhook` mode it begins at the end of the file, so the log-only history isn't sent | An event is written once, in one place, before anything else. A crash or a dead receiver loses nothing, and reading never waits | A POST inside the response handler (a slow receiver holds up reading; lost on a crash); a queue in memory (lost on restart) |
| SRW-E8 | **`eventId` is made from the key and its change number** (`version`): the first 32 hex characters of SHA-256 of `<key>@<version>`. Events that are not about a recommendation get a random id | If the watcher is killed after writing an event but before saving the state, it finds the same change again with the same `eventId`, and the receiver drops the repeat. A real change back and forth (A → B → A → B) gets new numbers, so it is never dropped | A random id (a repeat after a crash looks like a new change); an id from the old and new values (a real repeat of the same change would be dropped) |
| SRW-E9 | **Exit code 2 when the sign-in has ended**, and pm2 `stop_exit_codes: [2]` | A restart can't fix a sign-in. It would only loop on the sign-in page and may trigger MFA prompts. Exit 1 (crash) is restarted | Restarting on every exit; trying to sign in again automatically (needs a stored password and MFA secret) |
| SRW-E10 | **Playwright's bundled Chromium first.** `BROWSER_CHANNEL=msedge` (or `chrome`) if Conditional Access refuses it | The bundled browser needs nothing installed on Windows. Edge may be needed if company policy requires a compliant browser | Edge from the start (an extra dependency that may not be needed) |
| SRW-E11 | **The key is `<endpoint>#<ocId>`**, not the OC id alone | The same OC appears in several answers: the HMI setup answer (labels, limits) and, probably, the live values answer. Comparing across them would see false changes on every poll | Key by OC id only |

---

## 4. Architecture and design

### 4.1 Components

```
npm start  (SRW_MODE = discover | log | webhook)
  │
  ▼
browser.ts: Chromium, persistent profile (PROFILE_DIR)
  │  opens CEREBRA_URL, the SELO-3 Process View
  │  the page polls getData?url=/assetMonitoring/… by itself
  ▼
context.on('response')                              monitor.ts
  │  /getData + watched endpoint + 2xx + JSON?   ── no ──► skipped
  │  discover mode ──► data/raw/ (discover.ts), stop here
  ▼
extract(endpoint, json)                             extract.ts (pure)
  │  every operatingCharacteristics entry ─► snapshot per key
  │  watch list only
  ▼
diff(state, snapshots)                              state.ts ─► data/state.json
  │  new key            ─► recommendation_initial
  │  compared field ≠   ─► recommendation_changed
  ▼
events.ts ─► sinks/jsonl.ts ─► data/events.jsonl + console
                                   │
              webhook mode         ▼
              sinks/webhook.ts reads from webhook-position.json
                ─► POST WEBHOOK_URL (retry 1 s, 5 s, 30 s)
                ─► on failure: data/webhook_failed.jsonl

beside it, in monitor.ts:
  watchdog   no watched recommendation for STALE_AFTER_SEC ─► reload ─► data_stale / data_resumed
  sign-in    page on login.microsoftonline.com ─► session_expired ─► exit 2
```

| Planned file | Job | Stage |
| --- | --- | --- |
| `package.json` · `tsconfig.json` · `.gitignore` · `.env.example` | Node 20 project. Dependencies: `playwright`, `dotenv`. Dev: `typescript`, `tsx`, `vitest`, `@types/node`. The scripts of §4.7 | 1 |
| `src/config.ts` | Reads and checks `.env` and `config/watch.json`. A bad setting stops the watcher at start, with the reason | 1 |
| `src/browser.ts` | `launchPersistentContext(PROFILE_DIR, { headless, channel })`, shared by login, discover and the watcher | 1 |
| `src/login.ts` | `npm run login`: a visible browser. It waits until the Process View has loaded after the engineer signs in, then closes | 1 |
| `src/discover.ts` | Saves each answer to `data/raw/<time>_<endpoint>.json`, as received | 1 |
| `src/extract.ts` | Pure: `(endpoint, json) → Map<key, Snapshot>` (§4.2) | 2 |
| `src/state.ts` | Last snapshot and `version` per key, `diff()`, saved atomically to `data/state.json` | 2 |
| `src/events.ts` | Builds events (§4.3), including `eventId` (SRW-E8) | 2 |
| `src/sinks/jsonl.ts` | Appends to `data/events.jsonl` and prints one console line | 2 |
| `src/sinks/webhook.ts` | The sender of SRW-E7: position, POST with a timeout, retries, failed-events file; `npm run resend` | 3 |
| `src/monitor.ts` | `npm start`: the modes, the response listener, the watchdog, the sign-in check, `watcher_started` / `watcher_stopped`, a clean stop on SIGINT and SIGTERM | 1–4 |
| `src/replay.ts` | `npm run replay -- <folder>` (SRW-FR-14) | 2 |
| `config/watch.json` | Endpoints, the watch list, compared and ignored fields (§4.5) | 1–2 |
| `test/fixtures/` · `test/*.test.ts` | Real answers from stage 1, cut down to what the tests need. Tests for extract, state, events, the webhook sender and replay | 2–3 |
| `ecosystem.config.cjs` | pm2: restart on a crash, never on exit code 2 | 4 |

### 4.2 What counts as a recommendation and a change

- **Recommendation:** one entry of an `operatingCharacteristics` object, anywhere in a watched answer. Its key in that object is the OC id (for example `135165`). In the HMI setup answer seen on 18 Dec, an entry has `deviceName`, `deviceDesc`, `unit`, `expression`, `formattedExpression`, `maxSetpoint`, `minSetpoint`, `decimalScale`, `ouocId`, `ouocTagId`, `ouocType`, `ouocOrder` and others. **Which answer and which field carry the live recommendation is found in stage 1** (SRW-P2).
- **Key:** `<endpoint>#<ocId>`, for example `/assetMonitoring/getHmiParameters#135165` (SRW-E11). The endpoint is the getData `url` query value without its own query string.
- **Snapshot:** the entry's compared fields, as received, with no rounding. Nested values (objects, lists) are compared whole.
- **Compared fields:** `compareFields` in `watch.json`. Either a list of fields, or `"*"` for every field except `ignoreFields`.
- **Ignored by default:** fields that only change how a value is shown: `decimalScale`, `ouocOrder`. The list is settled in stage 1 against real answers.

**Rules,** in order, for each watched snapshot in an answer:

1. Its key is not in the state: `recommendation_initial` (unless `EMIT_INITIAL=false`). It is saved with `version` 1.
2. Every compared field is equal: nothing.
3. Any compared field differs: one `recommendation_changed` for the key. `changes` lists only the fields that differ. `version` goes up by 1.
4. A key in the state but missing from this answer is **not** a change. Whether a recommendation that disappears should be an event is SRW-P3.
5. Order of writing: the events of one answer are appended to `events.jsonl` first, then the state is saved. A crash between the two repeats the events with the same `eventId` (SRW-E8), and never loses one.

### 4.3 Data

**An event** (one line in `events.jsonl`, the body of one webhook POST):

| Field | In | Meaning |
| --- | --- | --- |
| `eventId` | all | 32 hex characters. From the key and `version` for recommendation events (SRW-E8), random for the others |
| `type` | all | `recommendation_initial`, `recommendation_changed`, `data_stale`, `data_resumed`, `session_expired`, `watcher_started`, `watcher_stopped` |
| `ts` | all | When the watcher read the answer, or when the event happened (UTC, ISO 8601) |
| `watcher` | all | `WATCHER_NAME`, for when more than one watcher runs |
| `endpoint` · `ocId` · `key` · `version` | recommendation | Which recommendation, and its change number |
| `deviceName` · `deviceDesc` | recommendation | As Cerebra sent them |
| `changes` | changed | `{ "<field>": { "old": …, "new": … } }`, the fields that differ only |
| `previous` · `current` | changed (`current` also in initial) | The whole snapshot before and now |
| `mode` | watcher_started | `log` or `webhook` |
| `reason` · `detail` | the other events | Why, for example `LOGIN_PAGE`, `NO_WATCHED_DATA`, `SIGTERM` |

Examples are in [`FLOWS.md`](FLOWS.md) §5.

**Files in `DATA_DIR`** (`data/`, git-ignored):

| File | Content |
| --- | --- |
| `events.jsonl` | Every event, one per line, append only. Also the webhook's outbox (SRW-E7). A few lines an hour are expected, so no rotation in stages 2–3. Checked again in stage 4 |
| `state.json` | The last snapshot and `version` of each key, and the time of the last watched recommendation read |
| `webhook-position.json` | How far the sender has got in `events.jsonl` (a byte offset) |
| `webhook_failed.jsonl` | Events the sender gave up on, with the last status or error. `npm run resend` sends them again |
| `raw/` | Discover mode, or `SAVE_RAW=true`: answers as received. Deleted after `RAW_KEEP_DAYS` |

### 4.4 Interfaces

**In: Cerebra (read only)**

| Source | How | Notes |
| --- | --- | --- |
| `…/getData?url=/assetMonitoring/<endpoint>…` | A copy of the page's own answers, through `context.on('response')`. The watcher never sends it | Endpoints in `watch.json`. Seen in devtools on 18 Dec (names cut off): `getHmiSubs…`, `getHMISubs…`, `getHmiPara…`, `setpointAcce…`. Full names in stage 1 |
| The page's address | `page.url()` after each navigation | `login.microsoftonline.com` means the sign-in has ended (SRW-FR-11) |

**Out: the webhook** (stage 3)

```
POST {WEBHOOK_URL}
Content-Type: application/json
Authorization: Bearer {WEBHOOK_TOKEN}        (when set)
X-SRW-Event-Id: {eventId}

{ one event, §4.3 }
```

| The receiver answers | The watcher |
| --- | --- |
| 2xx | Done. It moves to the next event |
| 408, 429, 5xx, timeout (`WEBHOOK_TIMEOUT_MS`), network error | Retries after 1 s, 5 s and 30 s. Then it writes the event to `webhook_failed.jsonl` and moves on |
| Any other 4xx | No retry: the receiver refused it. Straight to `webhook_failed.jsonl` |

What the receiver must do:
- **Drop a repeated `eventId`.** Delivery is at least once.
- **Expect events in order,** one at a time.
- **Treat `data_stale`, `session_expired` and `watcher_stopped` as "no current recommendation from the watcher."**

### 4.5 Settings

**`.env`** (git-ignored; `.env.example` is committed):

| Variable | Default | Meaning |
| --- | --- | --- |
| `SRW_MODE` | `log` | `discover`, `log` or `webhook` (§1) |
| `CEREBRA_URL` | — | The SELO-3 Process View's address. Required |
| `HEADLESS` | `true` | `false` shows the window. `npm run login` always shows it |
| `BROWSER_CHANNEL` | — (bundled Chromium) | `msedge` or `chrome` if the sign-in needs a managed browser (SRW-E10) |
| `PROFILE_DIR` | `.auth/profile` | The browser profile with the sign-in |
| `DATA_DIR` | `data` | The files of §4.3 |
| `STALE_AFTER_SEC` | `120` | SRW-FR-12. Set from the polling time measured in stage 1 (at least 3 polls) |
| `EMIT_INITIAL` | `true` | SRW-FR-7 |
| `SAVE_RAW` | `false` | Keep answers in `data/raw/` outside discover mode |
| `RAW_KEEP_DAYS` | `7` | How long saved answers are kept |
| `WEBHOOK_URL` | — | Needed for `webhook` mode. HTTPS, except `localhost` |
| `WEBHOOK_TOKEN` | — | Sent as `Authorization: Bearer`. Never printed |
| `WEBHOOK_TIMEOUT_MS` | `5000` | Per POST |
| `WATCHER_NAME` | the host name | In every event |

`webhook` mode without `WEBHOOK_URL`, or a `WEBHOOK_URL` that is plain HTTP and not `localhost`, stops the watcher at start with the reason. It never falls back to `log` without saying so.

**`config/watch.json`** (committed; the endpoint name is an example until stage 1):

```json
{
  "endpoints": ["/assetMonitoring/getHmiParameters"],
  "watch": { "ocIds": ["135165"], "namePattern": null },
  "compareFields": "*",
  "ignoreFields": ["decimalScale", "ouocOrder"]
}
```

### 4.6 When something fails

| Failure | What the watcher does |
| --- | --- |
| No watched recommendation for `STALE_AFTER_SEC` | Reloads the page |
| Still none `STALE_AFTER_SEC` after the reload | `data_stale`, once. It keeps reloading every `STALE_AFTER_SEC`, and sends `data_resumed` when data is back |
| The page is on the Microsoft sign-in page | `session_expired`, up to 30 s for the webhook to send it, then exit 2. pm2 doesn't restart it (SRW-E9). An engineer runs `npm run login` and starts it |
| An answer isn't 2xx, isn't JSON, or is cut off | Skipped and logged (at most once a minute per endpoint). The state is kept. No event is made from it |
| A watched OC is missing from one answer | Not a change (§4.2, rule 4). If no watched OC is read at all, the stale rule applies |
| The webhook is down, slow, or answers 408, 429 or 5xx | Retries after 1 s, 5 s and 30 s, then `webhook_failed.jsonl`, then the next event. Reading never waits (SRW-NFR-5) |
| The webhook answers another 4xx | No retry. Straight to `webhook_failed.jsonl`, with the status |
| The browser or the page crashes | Exit 1. pm2 restarts it, and it resumes from `state.json` |
| Killed between writing an event and saving the state | On restart it finds the same change, with the same `eventId`. The receiver drops the repeat (SRW-E8) |
| `state.json` can't be written (disk full, permissions) | Exit 1 with the reason. A watcher that can't remember would send repeats |
| `state.json` is unreadable at start | Kept aside as `state.json.bad-<time>`. It starts fresh, so every watched OC gets `recommendation_initial` again |
| Cerebra changes the screen or the shape of its answers | No watched OC is found, so the stale rule gives `data_stale`. Fixed in `watch.json` or `extract.ts`, with a new fixture and test |
| Conditional Access refuses the bundled Chromium at sign-in | `npm run login` stops with the page's message. Set `BROWSER_CHANNEL=msedge` and sign in again |
| The laptop sleeps (WSL) | When it wakes up, the stale rule or the sign-in check applies. Where it runs long term is SRW-P6 |

### 4.7 Running it

```bash
npm install
npx playwright install chromium         # WSL, once: sudo npx playwright install-deps chromium
cp .env.example .env                    # set CEREBRA_URL
npm run login                           # visible browser: sign in with Microsoft and MFA
npm run discover                        # stage 1: saves answers in data/raw/
npm start                               # SRW_MODE from .env: log or webhook
npm run replay -- test/fixtures         # saved answers through the steps, without a browser
npm run resend                          # sends webhook_failed.jsonl again
npm test
pm2 start ecosystem.config.cjs          # stage 4
```

On WSL2, the sign-in window uses WSLg. If it can't show a window, run the watcher on Windows itself (SRW-P6).

**To move to stage 2:** set `SRW_MODE=log`, set `config/watch.json` from what stage 1 found, then `npm start`.
**To move to stage 3:** set `WEBHOOK_URL` and `WEBHOOK_TOKEN`, test against a local echo server, then set `SRW_MODE=webhook` and restart.

---

## 5. Security and privacy

- **Read only** (SRW-NFR-1). The only page actions are opening `CEREBRA_URL` and reloading it.
- **The browser profile is a live sign-in.** `.auth/profile` holds the engineer's Microsoft sign-in, so treat it like a password. Folder mode 700, git-ignored, never copied to another machine, never in a backup others can read. To revoke it: delete `.auth/profile`, and sign the session out in the Microsoft account's sign-in settings.
- **A personal account.** The watcher acts as the engineer who signed in, and Cerebra's logs show that person. A service account is better if IT allows one (SRW-P8).
- **No credentials stored:** no password, no MFA secret.
- **Cookies, tokens and request headers are never read into events,** logged or sent to the webhook. Only response bodies are read.
- **Saved answers hold plant data.** `data/raw/` is git-ignored and kept `RAW_KEEP_DAYS`. Fixtures in `test/fixtures/` are cut down to what the tests need, and checked for names, ids of people and tokens before they are committed.
- **The webhook** uses HTTPS (except `localhost`) and a bearer token from `.env`. The event holds recommendation data only.

---

## 6. Verification plan

| Level | What is proven | Stage |
| --- | --- | --- |
| Discovery | The endpoint and field that carry the live recommendation. How often the page asks. That a change seen on screen is in the saved answers. Recorded in this document (§4.2, §4.4) | 1 |
| Unit | Extract on real fixtures: every OC found at any depth, the key, the watch list (ids, pattern, empty = all), compared and ignored fields, nested values compared whole. State: first sight, equal, one field changed, two fields changed, only an ignored field changed, an OC missing, `version` and `eventId`, the same `eventId` after a simulated crash, A → B → A → B giving four events. The shape of each event type | 2 |
| Replay | A folder of answers with one change gives exactly one `recommendation_changed`. The same folder again, with the saved state, gives nothing | 2 |
| Live, log only | One shift in `log` mode next to the Process View: every change an operator saw is in `events.jsonl`, with nothing extra. A reload and `data_stale` / `data_resumed` seen once, by cutting the network | 2 |
| Webhook contract | Against a local echo server: the body and headers; 5xx retried three times, then the failed file; other 4xx not retried; a slow receiver doesn't delay the log; a restart carries on from the saved position; `resend`; the first start in `webhook` mode doesn't send the log-only history | 3 |
| Restart | `kill -9` while running, then a restart: no event except same-`eventId` repeats; `watcher_started` written | 2–4 |
| Sign-in | A copy of the profile with its cookies cleared: `session_expired`, exit 2, and pm2 doesn't restart it | 4 |
| Mutation | Break each rule (ignore list, key, `version`, stale timer, retries, outbox position, exit code) and expect a failing test | 2–3 |
| Always on | 7 days: no missed or repeated change; the reload and `data_stale` counts reviewed with the owner | 4 |

---

## 7. Open items

| ID | Item | Needed by |
| --- | --- | --- |
| SRW-P1 | The Process View's address (it goes in `.env`, not in these documents) | Stage 1 |
| SRW-P2 | Which getData endpoint and field carry the live recommendation, and how often the page asks for them (found in stage 1) | Stage 2 |
| SRW-P3 | What "changed" means: the value, the recommendation text, or any field. And whether a recommendation that disappears should be an event | Stage 2 |
| SRW-P4 | The webhook's address and auth, and who owns the receiver | Stage 3 |
| SRW-P5 | The watch list: OC 135165 only, a list, or every OC on the Process View | Stage 2 |
| SRW-P6 | Where it runs long term: this WSL laptop (it sleeps; the sign-in window needs WSLg) or a server or VM that stays on | Stage 4 |
| SRW-P7 | A heartbeat event every N minutes for the closed-loop service, beyond started, stopped and stale | Stage 3 |
| SRW-P8 | An OK from the Cerebra owner and IT for an automated browser session with a personal SSO account, or a service account in its place | Stage 4 (ask now: it can take time) |
| SRW-P9 | Put `close_loop/selo` under git, with a remote | Stage 1 |
