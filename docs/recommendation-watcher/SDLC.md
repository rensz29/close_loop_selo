# SELO-3 Recommendation Watcher — Software Development Lifecycle

| | |
| --- | --- |
| **System** | Cerebra PDM (SELO-3 Process View) × the SELO-3 Recommendation Watcher (Playwright, TypeScript, Node 20) × the gateway's output `Write_inhibit` (through Kepware) |
| **Audience** | Engineering team (developers, reviewers, whoever operates the watcher) |
| **Status** | **Stage 3 (write `Write_inhibit`) built 18 Dec 2026**, after the owner approved it the same day. It replaces the webhook (SRW-D8). It is tested with a local fake page and a local fake gateway (§6). Not yet written to the real gateway: that waits for the live shift and the process owner's OK (SRW-P12). Stage 2 (log only) was built 18 Dec: the watcher logs the text shown after "Recommendation:" and nothing else (SRW-D7), tested on a local fake page and on a replay of the real capture (§6). Its live shift on the real Process View is still to do. Stage 1 was built and run on 18 Dec (§4.2). Stage 0 was approved on 18 Dec |
| **Repository** | `close_loop/selo`, on GitHub |
| **Companion doc** | [`FLOWS.md`](FLOWS.md) — the flows and requirements in plain language |
| **Last updated** | 2026-12-18 |

Cerebra's SELO-3 Process View shows a recommendation after the label **"Recommendation:"**, today *"Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization"*. The page polls Cerebra with `getData?url=/assetMonitoring/…` requests. The watcher is a Playwright process that keeps that page open in its own browser. It reads a copy of each answer, works out the text the screen shows after "Recommendation:", and compares it with the last text seen. When it changes, it writes an event to a JSONL log and the console. From stage 3 it also writes the plant output **`Write_inhibit`** through the gateway: `true` when the recommendation starts with "Inhibit", `false` for any other text, and `false` whenever it can't see the recommendation (SRW-D8, D9). **In Cerebra it only reads:** it never clicks, types, or sends a request of its own. `Write_inhibit` is the one thing it writes, anywhere.

This document records what is required, what was decided and why, how it will be built and verified, and what is still open. IDs are prefixed `SRW-` so they are never confused with the line name (SELO-3) or other projects' numbers.

**Data rule:** no Cerebra address, cookies, tokens, gateway address or gateway token in this repository's tracked files. They live in the git-ignored `.env` and `.auth/`. Examples use made-up values, apart from the recommendation label the owner gave.

---

## 1. Lifecycle overview

Each stage is a setting (`SRW_MODE`), so moving forward or back needs no code change.

| Stage | Mode | What happens | Done when | Status |
| --- | --- | --- | --- | --- |
| 0 · Spec | — | This document and the flows, reviewed by the owner | Both approved | Done (18 Dec) |
| 1 · Discover | `discover` | The project, the sign-in (`npm run login`) and discover mode. The watcher saves every getData answer from the Process View to `data/raw/`, as received | The endpoint and field that carry the live recommendation are found; how often the page asks for them is measured; a change seen on screen is found in the saved answers; answers saved as test fixtures (SRW-P2) | Built 18 Dec: 23 unit tests. Against a local fake page: the sign-in window opens through WSLg, the profile folder is mode 700, Ctrl+C prints the summary, and the index matches it line for line. On the real Process View for 4 minutes: 134 answers from 15 endpoints. The live values, their timing and a real flag change were found (§4.2). What to watch was decided the same day (SRW-D7) |
| 2 · Log only | `log` | Find the recommendation, compare its text, write events. Events go to `events.jsonl` and the console only | Unit and replay tests pass; one shift live next to the screen, with every change seen and nothing extra | Built 18 Dec: 64 unit tests. On a local fake page: the first sight, a change to a live label and back, stale → reload → `data_stale` → `data_resumed`, and a restart without repeats. A replay of the real capture finds the recommendation by its label and gives one first-sight event (§6). **Still to do: the live shift** on the real Process View |
| 3 · Write inhibit | `write` | The watcher also writes `true` or `false` to `Write_inhibit` through the gateway: at the start, on each flip, and `false` when it can't see the recommendation (SRW-FR-17 to FR-20). `log` mode logs the same decisions as a dry run and sends nothing | Unit tests and a contract test against a local fake gateway pass. The stage 2 live shift shows dry-run lines that match the screen. The process owner's OK (SRW-P12). Then a first real write, with the owner watching `Write_inhibit` on the PLC side | Built 18 Dec: 103 unit tests (39 new), 18 of 18 mutations caught, and end-to-end runs in `write` and `log` mode against a local fake page and gateway (§6). **Still to do:** the dry run on the live shift, SRW-P12, the first real write |
| 4 · Always on | `write`, without a window, under pm2 | The stale-data reload, the session alert, restarts without repeats, time for the last `false` on a stop (SRW-E19) | 7 days live on a machine that doesn't sleep (SRW-P6), with no wrong or missed write, and the owner signs off | Planned |

---

## 2. Requirements

### 2.1 Functional

| ID | Requirement | Stage | Status |
| --- | --- | --- | --- |
| SRW-FR-1 | The watcher opens `CEREBRA_URL` (the SELO-3 Process View) in its own Chromium and **keeps it open, around the clock**. The page's own polling brings the data. The only page actions are opening and reloading | 1 | Built for discover (18 Dec) |
| SRW-FR-2 | **Sign-in:** `npm run login` opens a visible browser on the Process View. An engineer signs in with Microsoft and MFA. The watcher waits until the Process View has loaded (a matching getData answer), keeps the browser profile in `PROFILE_DIR` and closes. Later runs reuse the profile without a window (SRW-E1) | 1 | Built (18 Dec) |
| SRW-FR-3 | **Read:** every response whose path ends in `/getData`, whose `url` is the setup or the live endpoint of `watch.json` (§4.5), with a 2xx status and a JSON body, is read once. All frames and pop-ups count (SRW-E2) | 2 | Built (18 Dec) |
| SRW-FR-4 | **Find the recommendation:** in a setup answer, the group that holds the anchor label is the recommendation's frame. The anchor is "Recommendation:", in any case, with or without the colon. The frame's other OCs, in widget order, make the recommendation's text. In a live answer, a label for one of those OCs replaces its setup text (§4.2) | 2 | Built (18 Dec) |
| SRW-FR-5 | **Nothing else:** only the recommendation's text is watched (SRW-D7). Alarm badges, tag values, the Step 4 recommendation and other labels make no events. `watch.json` `screens` can limit it to some screens; empty means every screen that has the label | 2 | Built (18 Dec) |
| SRW-FR-6 | **Change:** when the text differs from the last text for the same key (`recommendation@<screenId>`), one `recommendation_changed` with `changes.text` (old and new), `previous` and `current` | 2 | Built (18 Dec) |
| SRW-FR-7 | **First sight:** `recommendation_initial` when a key is not in the state yet. It comes with the first live answer after the setup answer, so it carries what the screen really shows. `EMIT_INITIAL=false` keeps the first text without an event | 2 | Built (18 Dec) |
| SRW-FR-8 | **No repeats after a restart:** the last snapshot and change number of each key are kept in `data/state.json`. After a restart, the first answer is compared with the saved state, so a change made while the watcher was down is sent once, and nothing else is sent again | 2 | Built (18 Dec) |
| SRW-FR-9 | **Log:** every event is appended to `data/events.jsonl` as one JSON line, and printed as one console line | 2 | Built (18 Dec) |
| SRW-FR-10 | ~~**Webhook:** every event POSTed to a closed-loop service~~. Replaced by SRW-FR-17 to FR-20, the write to `Write_inhibit` (SRW-D8). Never built | 3 | Replaced (18 Dec) |
| SRW-FR-11 | **Sign-in ended:** if the page stays on the Microsoft sign-in page (`login.microsoftonline.com`) for 30 s, at the start or later, the watcher writes `session_expired`, writes `false` to `Write_inhibit` (SRW-FR-18), and stops with exit code 2. The 30 s allow for the page passing through the sign-in page while it signs in again by itself | 2–3 | Built (18 Dec) |
| SRW-FR-12 | **Stale data:** if no live answer has come for `STALE_AFTER_SEC` (120 s), or no recommendation frame has been seen yet, the page is reloaded. If that is still so `STALE_AFTER_SEC` later, it writes `data_stale` (once), with the reason `NO_LIVE_DATA`, or `NO_RECOMMENDATION_FRAME` when the page isn't on the Process View. It keeps reloading every `STALE_AFTER_SEC`. The next live answer, with the frame known, writes `data_resumed` | 2 | Built (18 Dec) |
| SRW-FR-13 | **Discover:** `SRW_MODE=discover` (`npm run discover [-- --minutes=N]`) reads every getData answer, not only the watched endpoints. Each body is saved as received to `data/raw/<time>_<seq>_<endpoint>.json` **once per change**: an answer identical to the previous one for the same request is not saved again. Every answer gets a line in `data/raw/index.jsonl` (time, endpoint, request, method, status, size, file). A summary every minute and at the end shows, per request, how many answers, how many changed, and how often they come. It makes no events | 1 | Built (18 Dec) |
| SRW-FR-14 | **Replay:** `npm run replay -- <folder> [--out=<dir>]` sends the answers of a discover folder through the same steps as the watcher (`src/pipeline.ts`), in their order. It uses its own data folder (default `data/replay/<time>`), without a browser and without the gateway: it never writes `Write_inhibit` | 2 | Built (18 Dec) |
| SRW-FR-15 | **Watcher events:** `watcher_started` when watching begins (with the mode), and `watcher_stopped` on a clean stop (SIGINT, SIGTERM, exit 2), with the reason | 2 | Built (18 Dec) |
| SRW-FR-16 | **Setup reload:** the page is reloaded every `SETUP_RELOAD_MIN` (10) minutes, because it reads the setup text only when it loads (SRW-E14). 0 turns it off | 2 | Built (18 Dec) |
| SRW-FR-17 | **Inhibit value:** `true` when the recommendation's text starts with `inhibitPrefix` ("Inhibit", in `watch.json`), in any case, after leading spaces. Any other text is `false`, including an empty text and "Do not inhibit…". If several frames are watched, `true` when any of them starts with it | 3 | Built (18 Dec) |
| SRW-FR-18 | **`false` when the watcher can't see the recommendation** (SRW-D9). That means on `data_stale` (about 4 minutes without data or without the frame, SRW-FR-12), on `session_expired`, and on every stop it has time for (Ctrl+C, SIGTERM, browser closed, error). On a stop it tries for up to 10 s, then exits (SRW-E19). After `data_resumed` it writes the current value again | 3 | Built (18 Dec) |
| SRW-FR-19 | **When to write** (SRW-D10): once at the first decision after a start, then only when the value flips. A new text that keeps the value writes nothing. In `write` mode the value is POSTed to `WRITE_URL` (§4.4). A failed write is retried after 1 s, 5 s and 30 s, then every 30 s until it succeeds, always with the latest value (SRW-E15). Each write is logged as `inhibit_write`. In `log` mode the same decisions are logged with `result: "dry_run"`, and nothing is sent (SRW-E18) | 3 | Built (18 Dec) |
| SRW-FR-20 | **Each page load starts fresh:** before every reload, the watcher forgets the frames and live labels it knows, but not the saved state. Nothing is decided until the new load's setup answer and first live answer. If the page comes back on another screen, the old frame isn't used: the stale rule reports `NO_RECOMMENDATION_FRAME`, and the value goes `false`. Every reload restarts the stale timer (SRW-E17). If the frame was seen before and Cerebra sends nothing after the reload, the reason stays `NO_LIVE_DATA` | 3 | Built (18 Dec) |

### 2.2 Non-functional

| ID | Requirement | How it is met or measured |
| --- | --- | --- |
| SRW-NFR-1 **Read only in Cerebra, one write in the plant** | Never clicks, types or changes anything in Cerebra. The only write anywhere is `true` or `false` to `Write_inhibit`, in `write` mode | No `page.click`, `fill`, `route` or own requests to Cerebra in the code. The only page actions are `goto(CEREBRA_URL)` and `reload()`. The only request the watcher makes is the POST of SRW-FR-19, with a body of `true` or `false`. A code-review check before stage 4 |
| SRW-NFR-2 **Quick** | The event is written within 5 s of the answer that shows the change | Extract and compare are in memory, and the log append comes first (§4.3). The total delay is the page's own polling time (5.5 s for the live answer) + under 5 s. A new setup text is seen at the next reload (`SETUP_RELOAD_MIN`) |
| SRW-NFR-3 **Once** | The same change always has the same `eventId` in the log | `eventId` is made from the key and its change number (SRW-E8). A repeated change after a crash never flips `Write_inhibit` again: the write follows the value, not the events |
| SRW-NFR-4 **Nothing missed while running** | Every watched answer is compared | One listener on the browser context. Known limit: a change that comes and goes between two of the page's requests can't be seen |
| SRW-NFR-5 **The write never holds up reading** | A slow or dead gateway does not delay extract, compare or the log | The writer runs beside the pipeline and holds only the latest value (SRW-E15) |
| SRW-NFR-6 **Secrets stay local** | The browser profile, `.env` and saved answers are never committed, logged or passed on | `.gitignore`. Only response bodies are read, never headers or cookies. The token is never printed, even in a bad-settings message |
| SRW-NFR-7 **No extra load on Cerebra** | The same traffic as one engineer with the Process View open | One page. No requests of its own (SRW-E3). The reload every `SETUP_RELOAD_MIN` minutes is the same as an engineer pressing F5 (SRW-E14) |
| SRW-NFR-8 **Recovers by itself** | Stuck page, crash or restart need no person. Only an ended sign-in does | Reload rule (SRW-FR-12), pm2 restart on exit 1, resume from `state.json`, exit 2 on an ended sign-in (SRW-E9) |
| SRW-NFR-9 **Tested rules** | Each rule has a test that fails when the rule is broken | Unit tests on answers shaped like the real ones from stage 1, a replay of the real capture, and a mutation check before stages 3 and 4 |
| SRW-NFR-10 **Traceable** | Every event, every write and every error has a time and a reason | `events.jsonl` (UTC ISO times) and the pm2 log. Skipped answers are logged at most once a minute per endpoint. Each write is an `inhibit_write` line, with the value, the reason and the result |
| SRW-NFR-11 **Fail-safe** | `Write_inhibit` is `true` only while the watcher sees an "Inhibit" recommendation, with fresh data | SRW-FR-18 and FR-20. Known limit: a machine that loses power, crashes hard or sleeps can't write `false`. The value stays until the watcher runs again (SRW-P13) |

---

## 3. Decision record

### 3.1 Product decisions

| ID | Date | Decision | By |
| --- | --- | --- | --- |
| SRW-D1 | 18 Dec | The data comes from the **getData HTTP polling** the Process View already does. The page's socket.io traffic is not used | Owner |
| SRW-D2 | 18 Dec | **Microsoft SSO + MFA, signed in once by hand.** The watcher reuses the sign-in | Owner |
| SRW-D3 | 18 Dec | Events go to a **JSONL log + the console** ~~+ an HTTP webhook~~. The webhook was replaced by SRW-D8 | Owner |
| SRW-D4 | 18 Dec | **TypeScript on Node 20**, with Playwright | Owner |
| SRW-D5 | 18 Dec | **The SDLC and the flows are written and approved before any code**, in the same form as the earlier projects | Owner |
| SRW-D6 | 18 Dec | ~~**The watcher only reports.** Acting on a recommendation belongs to the closed-loop service~~. Replaced by SRW-D8 | Owner (approved plan) |
| SRW-D7 | 18 Dec | **Watch only the recommendation:** the text shown after "Recommendation:". Nothing else on the screen: not the alarm badges, the Step 4 recommendation or tag values. Chosen after stage 1 showed what is on the screen (§4.2) | Owner |
| SRW-D8 | 18 Dec | **Stage 3 writes the plant output `Write_inhibit` itself,** through the gateway's output API (a POST with the body `true` or `false`, §4.4). The value is `true` when the recommendation **starts with "Inhibit"**, in any case, and `false` otherwise. This replaces the webhook (SRW-D3) and "the watcher only reports" (SRW-D6) | Owner |
| SRW-D9 | 18 Dec | **`false` when the watcher can't see the recommendation:** stopped, signed out, or no data for about 4 minutes. Operators decide for themselves again, and a watcher that can't see can never leave the next starch batch blocked with nobody knowing why | Owner |
| SRW-D10 | 18 Dec | **Write at the start and on each flip only.** It doesn't repeat the value every few minutes, so there is no heartbeat (closes SRW-P7). A failed write is retried until it succeeds | Owner |

### 3.2 Engineering decisions

| ID | Decision | Why | Alternative rejected |
| --- | --- | --- | --- |
| SRW-E1 | **A persistent browser profile** (`launchPersistentContext(PROFILE_DIR)`) | Cerebra's sign-in may keep its tokens in `sessionStorage` (the MSAL default), which a saved storage state doesn't hold. The profile keeps Microsoft's sign-in cookies, so the page can sign in again by itself on each start | `storageState` saved to a JSON file (would need a new sign-in on every start if the tokens are in `sessionStorage`) |
| SRW-E2 | **One listener on the browser context** (`context.on('response')`) | Sees answers from every page, frame and pop-up. Reading a copy changes nothing in the page's traffic | `page.on('response')` (misses pop-ups and new pages); `page.route()` (sits in the page's traffic, so a bug in it could change or block what the page receives) |
| SRW-E3 | **Read the page's traffic, never call getData ourselves** | The page keeps doing its own sign-in, token refresh and request format. Cerebra sees one normal user. Nothing breaks if Cerebra changes how it signs requests | Calling getData directly with the captured cookies (faster, but it copies the page's auth and request format, and adds load) |
| SRW-E4 | **Compare the text only** (`COMPARED_FIELDS = ['text']` in `src/pipeline.ts`) | SRW-D7. Which OCs carry the text, and whether it came from the setup or a live label, are kept in the event but are not a change | Per OC and per field, with compare and ignore lists (the first design, before SRW-D7); a hash of the whole answer |
| SRW-E5 | **The state is on disk** (`data/state.json`, written to a temp file then renamed) | A restart neither repeats old changes nor misses one made while down (SRW-FR-8) | State in memory only |
| SRW-E6 | **Each stage is a setting** (`SRW_MODE` = `discover`, `log`, `write`) | Forward or back without a code change, as Power Guard's `GUARD_MODE` does | Separate scripts per stage |
| SRW-E7 | ~~**The log file is the webhook's outbox**~~. Replaced by SRW-E15 when the webhook was dropped (SRW-D8) | — | — |
| SRW-E8 | **`eventId` is made from the key and its change number** (`version`): the first 32 hex characters of SHA-256 of `<key>@<version>`. Events that are not about a recommendation get a random id | If the watcher is killed after writing an event but before saving the state, it finds the same change again with the same `eventId`, so anyone reading the log can drop the repeat. A real change back and forth (A → B → A → B) gets new numbers, so it is never dropped | A random id (a repeat after a crash looks like a new change); an id from the old and new values (a real repeat of the same change would be dropped) |
| SRW-E9 | **Exit code 2 when the sign-in has ended**, after writing `false` (SRW-FR-18), and pm2 `stop_exit_codes: [2]` | A restart can't fix a sign-in. It would only loop on the sign-in page and may trigger MFA prompts. Exit 1 (crash) is restarted | Restarting on every exit; trying to sign in again automatically (needs a stored password and MFA secret) |
| SRW-E10 | **Playwright's bundled Chromium first.** `BROWSER_CHANNEL=msedge` (or `chrome`) if Conditional Access refuses it | The bundled browser needs nothing installed on Windows. Edge may be needed if company policy requires a compliant browser | Edge from the start (an extra dependency that may not be needed) |
| SRW-E11 | **The key is `recommendation@<screenId>`** (with `#<n>` when a screen has more than one frame), not an OC id | The recommendation is found by its label (SRW-E12), so the key stays the same if the screen is rebuilt and its OC ids change | `<endpoint>#<ocId>`, the first design. A rebuilt screen would look like a new recommendation, and the old one would just go quiet |
| SRW-E12 | **Find the recommendation by its label**, not by OC 135165 | Stage 1 showed that OC 135165 is fixed text in a frame whose first label is "Recommendation:". If the screen is edited, the text may move to a new OC, but the label stays | Watching OC 135165 (misses a rebuilt screen) |
| SRW-E13 | **The text shown = the live label if there is one, else the setup text.** Nothing is decided until the first live answer after a start | The screen's dynamic texts come from `getHmiParameterState`, as labels by OC id (for example "CIP Final Rinse"). Deciding from the setup text before the first live answer would report a false change after every restart while a live label is shown. The replay test found this on 18 Dec | The setup text only (misses a live recommendation) |
| SRW-E14 | **Reload the page every `SETUP_RELOAD_MIN` (10) minutes** | The page asks for the setup answer only when it loads (stage 1). Without a reload, a new setup text would never be seen | Never reloading (misses setup changes); reloading every minute (more load, no gain) |
| SRW-E15 | **The writer holds one value, not a queue: the latest value wins.** It keeps the value it wants and the last value the gateway accepted, and sends when they differ | `Write_inhibit` is a state, not a list of events: only the latest value matters. If the gateway is down while the value goes `true` → `false`, it must send `false` when the gateway is back, never the old `true` first | An outbox of every write (SRW-E7), which would replay old values in order; a POST inside the response handler (a slow gateway would hold up reading) |
| SRW-E16 | **Plain HTTP is allowed only to `localhost` or a private address** (10.x, 172.16–31.x, 192.168.x). Any other address needs HTTPS | The gateway answers on plain HTTP inside the plant network. The token then travels unencrypted on that network (§5) | HTTPS only (the gateway doesn't offer it); plain HTTP to any address |
| SRW-E17 | **Forget the frames and labels before each reload** (SRW-FR-20) | Once the watcher writes to the plant, "it can see the recommendation" must mean "this page load showed it". In stage 2, a reload that landed on another screen kept the old frame in memory, and the live answers of the other screen kept the stale rule quiet. Found while specifying stage 3 | Keeping them across reloads (stage 2) |
| SRW-E18 | **`log` mode makes the same decisions as a dry run** (`inhibit_write` with `result: "dry_run"`) | The stage 2 live shift then checks the rule and its timing against the screen before anything is written to the plant | Checking the rule only against a fake gateway |
| SRW-E19 | **On a stop, it tries to write `false` for up to 10 s; pm2's `kill_timeout` is 15 s** | SRW-FR-18. pm2's default (1.6 s) would kill the watcher before the write could finish | Exiting at once (the value would stay as it was) |

---

## 4. Architecture and design

### 4.1 Components

```
npm start  (SRW_MODE = discover | log | write)
  │
  ▼
browser.ts: Chromium, persistent profile (PROFILE_DIR)
  │  opens CEREBRA_URL, the SELO-3 Process View
  │  the page polls getData?url=/assetMonitoring/… by itself
  ▼
context.on('response')                              watch.ts (discover mode: monitor.ts ─► data/raw/)
  │  /getData + setup or live endpoint + 2xx + JSON?   ── no ──► skipped
  ▼
Pipeline.handle(endpoint, json), one at a time      pipeline.ts
  │  setup answer ─► findFrames: the group with "Recommendation:"   recommendation.ts (pure)
  │  live answer  ─► liveLabels: label by OC id
  │  text shown = live label, else setup text (from the first live answer on)
  ▼
StateStore.observe(key, { text, … }, ['text'])       state.ts ─► data/state.json
  │  new key       ─► recommendation_initial
  │  text ≠ last   ─► recommendation_changed
  ▼
events.ts ─► sinks/jsonl.ts ─► data/events.jsonl + console, then the state is saved
  │
  ▼  the text each frame shows now, and whether the data is stale
inhibit.ts (pure)   true  = a recommendation is seen, and it starts with "Inhibit"
  │                 false = any other text, data_stale, session_expired, stopping
  │  differs from the last value the gateway accepted, or the first decision after a start?
  ▼
sinks/gateway.ts    log mode:   inhibit_write, dry_run (nothing sent)
                    write mode: POST WRITE_URL  true | false
                                retry 1 s, 5 s, 30 s, then every 30 s, latest value only

beside it, in watch.ts:
  staleness.ts    no live answer (or no frame) for STALE_AFTER_SEC ─► reload ─► data_stale (false) / data_resumed
  login-check.ts  on login.microsoftonline.com for 30 s ─► session_expired ─► false ─► exit 2
  setup reload    every SETUP_RELOAD_MIN minutes ─► forget frames and labels ─► reload
  stop            Ctrl+C, SIGTERM, browser closed, error ─► false (up to 10 s) ─► watcher_stopped ─► exit
```

| File | Job | Stage |
| --- | --- | --- |
| `package.json` · `tsconfig.json` · `.gitignore` · `.env.example` | Node 20 project. Dependencies: `playwright`, `dotenv`. Dev: `typescript`, `tsx`, `vitest`, `@types/node`. The scripts of §4.7 | 1 |
| `src/config.ts` | Reads and checks `.env` and `config/watch.json`. A bad setting stops the watcher at start, with the reason | 1 |
| `src/browser.ts` | `launchPersistentContext(PROFILE_DIR, { headless, channel })`, shared by login, discover and the watcher | 1 |
| `src/login.ts` | `npm run login`: a visible browser. It waits until the Process View has loaded after the engineer signs in, then closes | 1 |
| `src/discover.ts` | Saves each changed body to `data/raw/` and indexes every answer. Per-request counts and timing for the summary. Deletes saved bodies after `RAW_KEEP_DAYS` | 1 |
| `src/getdata.ts` | Pure: reads the inner endpoint from a getData address; recognises Microsoft's sign-in pages; `safeUrl()` prints an address without its query or fragment, which can hold sign-in codes | 1 |
| `src/display.ts` | Pure: points the visible browser at WSLg's display `:0` when `DISPLAY` holds an old remote X address (this laptop's `~/.bashrc` sets it to the DNS server's address) | 1 |
| `src/env.ts` | Loads `.env` | 1 |
| `src/recommendation.ts` | Pure: `findFrames` (the "Recommendation:" frames of a setup answer), `liveLabels` (labels by OC id from a live answer), `currentRecommendations` (the text each frame shows) (§4.2) | 2 |
| `src/pipeline.ts` | One answer in, events out, one at a time, for the watcher and for replay. Log first, then the state (§4.2, rule 5). Keeps the text each frame shows now. Forgets frames and labels before a reload (SRW-FR-20) | 2–3 |
| `src/state.ts` | Last snapshot and `version` per key, `observe()`, saved atomically to `data/state.json`. An unreadable file is kept aside | 2 |
| `src/events.ts` | Builds events (§4.3), including `eventId` (SRW-E8) | 2 |
| `src/sinks/jsonl.ts` | Appends to `data/events.jsonl` and prints one console line | 2 |
| `src/staleness.ts` | Pure: the stale rule of SRW-FR-12 as a small state machine. Every reload restarts its timer (SRW-FR-20) | 2–3 |
| `src/login-check.ts` | SRW-FR-11: on Microsoft's sign-in page for 30 s | 1–2 |
| `src/watch.ts` | `SRW_MODE=log` and `write`: the page, the response listener, the stale rule, the setup reload, the sign-in check, the writer, `watcher_started` / `watcher_stopped`, a clean stop with the last `false` | 2–3 |
| `src/inhibit.ts` | Pure: the value from the texts shown and the stale state (SRW-FR-17, FR-18), and whether it must be sent (SRW-FR-19) | 3 |
| `src/sinks/gateway.ts` | The writer of SRW-E15: POST with a timeout, retries, latest value only, `inhibit_write` lines; the dry run in `log` mode | 3 |
| `src/monitor.ts` | `npm start` / `npm run discover`: picks the mode; discover mode itself. A closed console never stops it (§4.6) | 1–4 |
| `src/replay.ts` | `npm run replay -- <folder>` (SRW-FR-14). Never writes to the gateway | 2 |
| `config/watch.json` | The setup and live endpoints, the anchor label, the screens, the inhibit prefix (§4.5) | 2–3 |
| `test/fixtures.ts` · `test/*.test.ts` | Answers shaped like the real ones, with made-up ids. Tests for the config, getData addresses, discover, the recommendation, the state, the pipeline and replay, the stale rule, the sign-in check, the inhibit rule, and the writer against a local fake gateway | 1–3 |
| `ecosystem.config.cjs` | pm2: restart on a crash, never on exit code 2; `kill_timeout` 15 s (SRW-E19) | 4 |

### 4.2 What counts as a recommendation and a change

**What stage 1 found (18 Dec, 4 minutes on the real Process View).** The real tag names are in the local capture (`data/raw/`), not in this repository.

- **Every request is a GET** with no body. The inner `url` is `/assetMonitoring/<name>/?format=json`. So the endpoint, which is the key's first part, keeps its trailing slash, for example `/assetMonitoring/getHmiParameterRecentData/`.
- **The page asks for the following:**

  | Endpoint | How often | What it holds |
  | --- | --- | --- |
  | `getHmiParameterRecentData/` | 5.5 s | The live tag values: `data["<tag>_#<site>"] = { value, lastUpdateDate, ouocTagId, oussid, priority }`, 72 tags |
  | `getHmiParameterState/` | 5.5 s | Display state driven by tags (labels, colours): `data["<tag>_#<site>"]["<widget>"]["1"] = { label \| fill, propertyList }`, 47 tags |
  | `updateModeOfOperation/` | 6 s | Mode of operation |
  | `getLastReported/` · `getNotifications/` | 33 s | Last report times, active notifications |
  | `getHMISubsystemMetaData/` | at start | The screen's setup: groups, widgets and their `operatingCharacteristics` |
  | 9 others | once | Asset list, user settings, units, permissions… |

- **OC 135165 is fixed text, not a live value.** It is a static label (`property_type: "text"`, no tag, `staticFlag: 1`) in a two-label design frame. The first label is "Recommendation:" (OC 135164), and the second is the full sentence *"Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization"*. It changes only if someone edits the screen.
- **Cerebra's own recommendation fields.** Every OC in the setup has `recommendationFlag` and `recommendationMessage`. They are set on **11 alarm badges** in one group, for example "high starch supply to pasteurization". Each badge has a tag that is 0 or 1 (a live value in `getHmiParameterRecentData`, with its colour in `getHmiParameterState`), and a fixed "Prognosis … Intervention …" message.
- **A step recommendation.** One group is a step sequence. Its Step 4 ("Release Sampling and Proceed") compares a predicted value and a confidence score with a threshold of 80, then shows either "Release sampling and proceed" or "Go for the lab testing". The operator accepts or rejects it, and that is posted to `/assetMonitoring/saveRecommendation/`.
- **A real change was seen.** The high-starch-supply badge's tag went 0 → 1 → 0 → 1 → 0 within 30 s. This flag sits next to the starch sentence of OC 135165 in meaning. A flag can flap like this, so the closed-loop side needs a hold time (SRW-P10).

**What is watched (SRW-D7, 18 Dec): the recommendation only.** That is the text the screen shows after the label "Recommendation:".

- **Frame:** in a setup answer (`getHMISubsystemMetaData/`), `data.hmiOperatingUnitGraphics[<screenId>][<groupId>]` is a group of widgets. A group with an OC whose `deviceName` is the anchor label is a recommendation frame. The anchor is `anchorLabel` in `watch.json`, matched in any case, with or without the colon and extra spaces. "Recommendations:" does not match. On 18 Dec there was one frame, on screen 578.
- **Its text:** the `deviceName` (else `deviceDesc`) of the frame's other OCs, in `hmiWidgetList` order, joined with a space. Runs of white space count as one. Text written after the label in the label's own OC ("Recommendation: Check the pump.") comes first.
- **Live label:** in a live answer (`getHmiParameterState/`), `data["<tag>_#<site>"][<widgetId>] = { "1": { label, propertyList }, widgetPropertyId: <ocId> }` gives an OC a label. A label for one of the frame's OCs replaces its setup text. When several tags label the same OC, the label from the OC's own `EXPRESSION_<ocId>` tag wins. On 18 Dec no live label pointed at the recommendation, so its text came from the setup.
- **Key:** `recommendation@<screenId>`, or `recommendation@<screenId>#<n>` when a screen has more than one frame (SRW-E11).
- **Snapshot:** `{ screenId, groupId, text, source, ocIds }`. `source` is `live` when a live label was used. **Only `text` is compared** (SRW-E4).

**Rules,** in order, for each frame:

1. Its key is not in the state: `recommendation_initial` (unless `EMIT_INITIAL=false`). It is saved with `version` 1.
2. The text is the same: nothing. Other details of the snapshot are kept up to date without an event.
3. The text differs: one `recommendation_changed`, with `changes.text` (old and new). `version` goes up by 1.
4. A frame missing from a setup answer, or a setup answer for another screen, is **not** a change. If no frame is seen after a start or a reload, the stale rule reports `NO_RECOMMENDATION_FRAME` (SRW-FR-12, FR-20), and `Write_inhibit` goes `false`.
5. Order of writing: the events of one answer are appended to `events.jsonl` first, then the state is saved. A crash between the two repeats the events with the same `eventId` (SRW-E8), and never loses one.
6. Until the first live answer after a start, nothing is decided: a live label may be in force (SRW-E13). The first event comes within one live poll (5.5 s) of the page loading.

**The value for `Write_inhibit`** (stage 3, SRW-D8 to D10). The writer looks at it after every answer and every watcher event:

| The watcher… | Value |
| --- | --- |
| hasn't decided anything since the start | Nothing written yet. The gateway keeps the value it has |
| sees a recommendation that starts with "Inhibit" (any frame), and the data isn't stale | `true` |
| sees only other texts, or an empty text | `false` |
| has written `data_stale` (about 4 minutes without data or without the frame), and no `data_resumed` since | `false` |
| has written `session_expired`, or is stopping | `false` |

A reload doesn't change the value by itself. The last text counts until the new page load decides again, or until the stale rule fires. The value is sent when it differs from the last value the gateway accepted in this run. So the first decision after a start is always sent, and later only flips are sent.

### 4.3 Data

**An event** (one line in `events.jsonl`):

| Field | In | Meaning |
| --- | --- | --- |
| `eventId` | all | 32 hex characters. From the key and `version` for recommendation events (SRW-E8), random for the others |
| `type` | all | `recommendation_initial`, `recommendation_changed`, `inhibit_write`, `data_stale`, `data_resumed`, `session_expired`, `watcher_started`, `watcher_stopped` |
| `ts` | all | When the watcher read the answer, or when the event happened (UTC, ISO 8601) |
| `watcher` | all | `WATCHER_NAME`, for when more than one watcher runs |
| `key` · `version` · `screenId` | recommendation (`key` and `version` also in `inhibit_write` from a text) | Which recommendation (`recommendation@578`), its change number, its screen |
| `text` | recommendation, `inhibit_write` from a text | The recommendation's text, as the screen shows it |
| `value` | inhibit_write | `true` or `false`: the value for `Write_inhibit` |
| `result` · `status` · `attempt` | inhibit_write | `dry_run` (`log` mode, nothing sent), `ok` (the gateway answered 2xx) or `failed` (logged once per run of failures); the HTTP status, if there was one; which try |
| `endpoint` | recommendation | The answer that showed it: the setup or the live endpoint |
| `changes` | changed | `{ "text": { "old": …, "new": … } }` |
| `previous` · `current` | changed (`current` also in initial) | The whole snapshot before and now: `{ screenId, groupId, text, source, ocIds }` |
| `mode` | watcher_started | `log` or `write` |
| `reason` · `detail` | inhibit_write and the other events | Why, for example `RECOMMENDATION` (an `inhibit_write` decided by a text), `LOGIN_PAGE`, `NO_LIVE_DATA`, `NO_RECOMMENDATION_FRAME`, `SIGINT`, `SIGTERM`, `BROWSER_CLOSED`, `ERROR`. A `detail` never holds the token or the gateway's address |

Examples are in [`FLOWS.md`](FLOWS.md) §5.

**Files in `DATA_DIR`** (`data/`, git-ignored):

| File | Content |
| --- | --- |
| `events.jsonl` | Every event, one per line, append only. A few lines an hour are expected, so no rotation in stages 2–3. Checked again in stage 4 |
| `state.json` | The last snapshot and `version` of each key, and since when it shows that text. The last value written to `Write_inhibit` is not kept: each start sends its first decision (SRW-FR-19) |
| `raw/` | Discover mode, or `SAVE_RAW=true`: answers as received. Deleted after `RAW_KEEP_DAYS` |

### 4.4 Interfaces

**In: Cerebra (read only)**

| Source | How | Notes |
| --- | --- | --- |
| `…/getData?url=/assetMonitoring/<endpoint>/?format=json` | A copy of the page's own answers, through `context.on('response')`. The watcher never sends it | Endpoints in `watch.json`. All GET. The endpoints and how often each comes are in §4.2 |
| The page's address | `page.url()` after each navigation | `login.microsoftonline.com` means the sign-in has ended (SRW-FR-11) |

**Out: the gateway, `Write_inhibit`** (stage 3, `write` mode only)

```
POST {WRITE_URL}        for example http://<gateway>:<port>/data/v1/connections/<connection>/outputs/Write_inhibit/value
Content-Type: application/json
Authorization: Bearer {WRITE_TOKEN}

true                    (or false: a bare JSON boolean, nothing else)
```

| The gateway answers | The watcher |
| --- | --- |
| 2xx | Accepted: this is now the last value written. `inhibit_write` with `result: "ok"`. The body of the answer is not used |
| Anything else, a timeout (`WRITE_TIMEOUT_MS`) or a network error | `inhibit_write` with `result: "failed"` and the status, once per run of failures. It retries after 1 s, 5 s and 30 s, then every 30 s, each time with the value it wants at that moment (SRW-E15). A 401 or 404 is retried too, but it only comes right after `.env` is fixed and the watcher restarted |

What the PLC side should know:
- **`true`** means the watcher sees a recommendation that starts with "Inhibit", and its data is no more than about 4 minutes old.
- **`false`** is written for any other text, and when the watcher stops cleanly, loses the sign-in, or loses the data.
- **Writes come at the start and on flips only.** There is no repeat and no heartbeat (SRW-D10). A watcher whose machine dies or sleeps can't write `false` (SRW-P13).

### 4.5 Settings

**`.env`** (git-ignored; `.env.example` is committed):

| Variable | Default | Meaning |
| --- | --- | --- |
| `SRW_MODE` | `log` | `discover`, `log` or `write` (§1) |
| `CEREBRA_URL` | — | The SELO-3 Process View's address. Required |
| `HEADLESS` | `true` | `false` shows the window. `npm run login` always shows it |
| `BROWSER_CHANNEL` | — (bundled Chromium) | `msedge` or `chrome` if the sign-in needs a managed browser (SRW-E10) |
| `PROFILE_DIR` | `.auth/profile` | The browser profile with the sign-in |
| `DATA_DIR` | `data` | The files of §4.3 |
| `STALE_AFTER_SEC` | `120` | SRW-FR-12. The live answer comes every 5.5 s, so 120 s is about 20 missed polls |
| `SETUP_RELOAD_MIN` | `10` | SRW-FR-16. Reload this often to read the setup text again. `0` = never |
| `EMIT_INITIAL` | `true` | SRW-FR-7 |
| `SAVE_RAW` | `false` | Keep answers in `data/raw/` outside discover mode |
| `RAW_KEEP_DAYS` | `7` | How long saved answers are kept |
| `WRITE_URL` | — | Needed for `write` mode: the gateway's address for `Write_inhibit`. HTTPS, or plain HTTP to `localhost` or a private address (SRW-E16) |
| `WRITE_TOKEN` | — | Needed for `write` mode. Sent as `Authorization: Bearer`. Never printed |
| `WRITE_TIMEOUT_MS` | `5000` | Per POST |
| `WATCHER_NAME` | the host name | In every event |

`write` mode without `WRITE_URL` or `WRITE_TOKEN`, or with a plain-HTTP `WRITE_URL` to a public address, stops the watcher at start with the reason. It never falls back to `log` without saying so. `log` mode never sends, even when `WRITE_URL` is set.

**`config/watch.json`** (committed):

```json
{
  "setupEndpoint": "/assetMonitoring/getHMISubsystemMetaData/",
  "liveEndpoint": "/assetMonitoring/getHmiParameterState/",
  "anchorLabel": "Recommendation:",
  "screens": [],
  "inhibitPrefix": "Inhibit"
}
```

Endpoints are compared without their trailing slash and case. `screens` empty means every screen that has the label. `inhibitPrefix` is matched at the start of the text, in any case, after leading spaces (SRW-FR-17).

### 4.6 When something fails

| Failure | What the watcher does |
| --- | --- |
| No live answer (or no frame yet) for `STALE_AFTER_SEC` | Reloads the page. `Write_inhibit` keeps its value |
| Still none `STALE_AFTER_SEC` after the reload | `data_stale`, once, and `false`. It keeps reloading every `STALE_AFTER_SEC`. When data is back: `data_resumed`, and the current value |
| The page is on the Microsoft sign-in page | `session_expired`, `false` (up to 10 s), then exit 2. pm2 doesn't restart it (SRW-E9). An engineer runs `npm run login` and starts it |
| A reload lands on another screen | The old frame is forgotten (SRW-FR-20), so the stale rule gives `NO_RECOMMENDATION_FRAME` and `false` after about 4 minutes |
| An answer isn't 2xx, isn't JSON, or is cut off | Skipped and logged (at most once a minute per endpoint). The state is kept. No event is made from it |
| The frame is missing from a setup answer | Not a change (§4.2, rule 4). If it is never seen, the stale rule gives `data_stale` with `NO_RECOMMENDATION_FRAME` |
| `CEREBRA_URL` opens the Cerebra home page, not the Process View | The watcher never clicks, so it never reaches the frame. It warns at each reload, then `data_stale` (`NO_RECOMMENDATION_FRAME`). Fix: set `CEREBRA_URL` to the Process View's own address |
| The console goes away (a closed pipe, a detached terminal) | Ignored. Every event is in the log file. Found 18 Dec, when a closed pipe crashed the watcher on its next console line (EPIPE) |
| The gateway is down, slow, or answers with an error | `inhibit_write` `failed`, once. Retries after 1 s, 5 s and 30 s, then every 30 s, with the latest value. Reading and the log never wait (SRW-NFR-5) |
| The gateway refuses the token (401, 403) or the address (404) | The same retries, with the status in the log. Fix `WRITE_TOKEN` or `WRITE_URL` in `.env` and restart |
| The value flips while the gateway is down | Only the latest value is sent when it is back (SRW-E15) |
| The browser or the page crashes | `false`, then exit 1. pm2 restarts it, it resumes from `state.json`, and it writes the current value once it sees the recommendation again |
| The watcher's machine loses power, Node crashes hard, or the laptop sleeps | Nothing can be written: `Write_inhibit` keeps its last value until the watcher runs again. If that was `true`, batch starts stay blocked. Needs a decision (SRW-P13) and a machine that doesn't sleep (SRW-P6) |
| Killed between writing an event and saving the state | On restart it finds the same change, with the same `eventId` (SRW-E8). `Write_inhibit` follows the value, so the repeat doesn't flip it again |
| `state.json` can't be written (disk full, permissions) | `false`, then exit 1 with the reason. A watcher that can't remember would log repeats |
| `state.json` is unreadable at start | Kept aside as `state.json.bad-<time>`. It starts fresh, so the recommendation gets `recommendation_initial` again |
| Cerebra changes the screen or the shape of its answers | A rebuilt screen is still found by its label. If the label or the answer's shape changes, no frame is found and the stale rule gives `data_stale` (`NO_RECOMMENDATION_FRAME`). Fixed in `watch.json` (`anchorLabel`) or `src/recommendation.ts`, with a new fixture and test |
| Conditional Access refuses the bundled Chromium at sign-in | `npm run login` stops with the page's message. Set `BROWSER_CHANNEL=msedge` and sign in again |
| The laptop sleeps (WSL) | When it wakes up, the stale rule or the sign-in check applies. Where it runs long term is SRW-P6 |

### 4.7 Running it

```bash
npm install
npx playwright install chromium         # WSL, once: sudo npx playwright install-deps chromium
cp .env.example .env                    # set CEREBRA_URL
npm run login                           # visible browser: sign in with Microsoft and MFA
npm run discover                        # stage 1: saves answers in data/raw/
npm start                               # SRW_MODE from .env: log or write
npm run replay -- test/fixtures         # saved answers through the steps, without a browser or the gateway
npm test
pm2 start ecosystem.config.cjs          # stage 4
```

On WSL2, the sign-in window uses WSLg, and the watcher points it at WSLg's display `:0` by itself when `DISPLAY` holds an old remote X address (`src/display.ts`). If it still can't show a window, run the watcher on Windows itself (SRW-P6). `npm run discover -- --minutes=30` stops by itself after 30 minutes.

**To move to stage 2:** set `SRW_MODE=log`, and set `CEREBRA_URL` to the Process View's own address (SRW-P11). `npm run replay -- data/raw` first shows what the watcher would report from a discover capture. Then `npm start`. The first event comes within a few seconds of the page loading.

**To move to stage 3,** in this order:
1. Run the live shift in `log` mode. The `inhibit_write` lines (`dry_run`) must match the screen: `true` while it shows "Inhibit…", `false` for anything else and when the data stops.
2. Get the process owner's OK (SRW-P12).
3. Put `WRITE_URL` and `WRITE_TOKEN` in `.env`.
4. With the owner watching `Write_inhibit` on the PLC side: set `SRW_MODE=write` and run `npm start`. Expect `inhibit_write` `true` `ok` (or `false`, whatever the screen says). Press Ctrl+C and expect `inhibit_write` `false` `ok`. Then start it again.

---

## 5. Security and privacy

- **Read only in Cerebra** (SRW-NFR-1). The only page actions are opening `CEREBRA_URL` and reloading it.
- **One write to the plant.** In `write` mode, the only request the watcher makes is the POST of `true` or `false` to `WRITE_URL`. The code has no other output. The value follows the rules of §4.2, and it is `false` when in doubt (SRW-NFR-11). Writing to the plant needs the process owner's OK first (SRW-P12).
- **The browser profile is a live sign-in.** `.auth/profile` holds the engineer's Microsoft sign-in, so treat it like a password. Folder mode 700, git-ignored, never copied to another machine, never in a backup others can read. To revoke it: delete `.auth/profile`, and sign the session out in the Microsoft account's sign-in settings.
- **A personal account.** The watcher acts as the engineer who signed in, and Cerebra's logs show that person. A service account is better if IT allows one (SRW-P8).
- **No credentials stored:** no password, no MFA secret.
- **Cookies, tokens and request headers are never read into events,** logged or sent to the gateway. Only response bodies are read.
- **Saved answers hold plant data.** `data/raw/` is git-ignored and kept `RAW_KEEP_DAYS`. Fixtures in `test/fixtures/` are cut down to what the tests need, and checked for names, ids of people and tokens before they are committed.
- **The gateway token crosses the plant network unencrypted,** because the gateway offers no HTTPS (SRW-E16). Anyone who can read that network's traffic can read the token. It lives in `.env` only, and it is never printed or logged. The gateway's address is kept out of tracked files too.

---

## 6. Verification plan

| Level | What is proven | Stage |
| --- | --- | --- |
| Discovery | The endpoint and field that carry the live recommendation. How often the page asks. That a change seen on screen is in the saved answers. Recorded in this document (§4.2, §4.4) | 1 |
| Unit | **Done 18 Dec: 64 tests.** The anchor (case, colon, spaces; "Recommendations:" refused); frames on the right screen only, in widget order, numbered when there are several; live labels by OC id, `EXPRESSION_<ocId>` first; the text shown. State: first sight, same, changed, A → B → A → B as one first sight and three changes, saved and loaded, an unreadable file kept aside. Pipeline: no event before the first live answer; a live label on and off; alarm badges and tag values ignored; no repeat after a restart; a change made while down sent once; no false change after a restart while a live label is shown; the same `eventId` after a crash between the log and the state; order kept. The stale rule; the sign-in check (a passing visit to the sign-in page is not an ended sign-in) | 2 |
| Replay | **Done 18 Dec.** The real 4-minute capture (3 setup, 37 live answers) gives exactly one `recommendation_initial`, screen 578, with the starch text. The same capture again, with its saved state, gives nothing. A fake folder gives the same events and ids in a fresh folder | 2 |
| Fake page | **Done 18 Dec.** `npm start` against a local page that changes the text: `watcher_started`, the first sight, the change to a live label at 12 s and back at 24 s, a reload, `data_stale` (`NO_LIVE_DATA`) during a 25 s outage, `data_resumed`, and `watcher_stopped` on Ctrl+C. An alarm badge flipping every 2 s made no events. A restart on the same state wrote only started and stopped | 2 |
| Live, log only | One shift in `log` mode next to the Process View: every change an operator saw is in `events.jsonl`, with nothing extra. The `inhibit_write` dry-run lines match the screen. A reload and `data_stale` / `data_resumed` seen once, by cutting the network | 2–3 |
| Unit, stage 3 | **Done 18 Dec: 39 new tests.** The prefix rule (case, leading spaces, "Do not inhibit…" is `false`, empty is `false`, any frame of several); the value table of §4.2; first decision sent, then flips only; a new text with the same value sends nothing; frames and labels forgotten before a reload, and the stale timer restarted; the settings refused (plain HTTP to a public address, `write` mode without a token) | 3 |
| Gateway contract | **Done 18 Dec, in the unit tests.** Against a local fake gateway: the body is a bare `true` or `false`, with the headers. `false` on `data_stale`, on `session_expired` (before exit 2), and on Ctrl+C (before the exit). The current value after `data_resumed`. A failing gateway retried with the latest value only (`true` wanted while it is down, then `false`: only `false` is sent). A slow gateway doesn't delay the log. `log` mode sends nothing. The token is in no log line | 3 |
| End-to-end, fake | **Done 18 Dec.** `npm start` in `write` mode against a local fake page and gateway. `true` at the start. `false` on a live label, refused once with a 503 and accepted on the 1 s retry. `true` when the label went. `false` on `data_stale` (`NO_LIVE_DATA`) during a 25 s outage. `true` on `data_resumed`. No flip at the setup reload. `false` on Ctrl+C before `watcher_stopped`. No token or gateway address in the log. In `log` mode with `WRITE_URL` set: dry-run lines only, and the gateway got no request | 3 |
| First real write | With the owner watching `Write_inhibit` on the PLC side: the value the screen calls for after the start, `false` after Ctrl+C. Only after SRW-P12 | 3 |
| Restart | `kill -9` while running, then a restart: no event except same-`eventId` repeats; `watcher_started` written; the current value written once | 2–4 |
| Sign-in | A copy of the profile with its cookies cleared: `session_expired`, `false`, exit 2, and pm2 doesn't restart it | 4 |
| Mutation | Break each rule (key, `version`, stale timer, the prefix, the flip check, the `false` on stale and stop, latest value wins, exit code) and expect a failing test. **Stage 3, 18 Dec: 18 of 18 caught** (prefix case and spaces, any frame, the blind rule, the flip check, latest value wins, `false` on stop, waiting for a request in flight, the retry wait cut short, one failed line per run, log mode sends nothing, forgetting frames and labels, replacing what is shown, the stale timer restart, the silent-Cerebra reason, the private-address rule, the token check) | 2–3 |
| Always on | 7 days: no missed or repeated change; the reload and `data_stale` counts reviewed with the owner | 4 |

---

## 7. Open items

| ID | Item | Needed by |
| --- | --- | --- |
| SRW-P1 | ~~The Process View's address~~: in `.env` (18 Dec) | Done |
| SRW-P2 | ~~Which getData endpoint carries the live values, and how often~~: `getHmiParameterRecentData/` every 5.5 s, and the display state in `getHmiParameterState/` (§4.2). The field follows from SRW-P3 | Done (18 Dec) |
| SRW-P3 | ~~What to watch, and a frame that disappears~~: the recommendation only (SRW-D7). A page load without the frame gives `data_stale` (`NO_RECOMMENDATION_FRAME`) and `false` (SRW-FR-20). No separate event | Done (18 Dec) |
| SRW-P4 | ~~The webhook's address and auth~~: the gateway's output API for `Write_inhibit`, with a bearer token, given 18 Dec (SRW-D8). The address and token go in `.env` | Done (18 Dec) |
| SRW-P5 | ~~The watch list~~: the recommendation only (SRW-D7) | Done (18 Dec) |
| SRW-P6 | Where it runs long term: this WSL laptop (it sleeps, which leaves `Write_inhibit` as it was, SRW-P13; the sign-in window needs WSLg) or a server or VM that stays on | Stage 4 |
| SRW-P7 | ~~A heartbeat~~: not wanted. Writes at the start and on flips only (SRW-D10). See SRW-P13 | Done (18 Dec) |
| SRW-P8 | An OK from the Cerebra owner and IT for an automated browser session with a personal SSO account, or a service account in its place | Stage 4 (ask now: it can take time) |
| SRW-P9 | ~~Put `close_loop/selo` under git, with a remote~~: on GitHub (18 Dec) | Done |
| SRW-P10 | ~~Flapping flags~~: not needed, because the badges are not watched (SRW-D7). If a live label ever drives the recommendation and flaps, the same question comes back | — |
| SRW-P11 | ~~`CEREBRA_URL` must be the Process View's own address~~: changed in `.env` on 18 Dec. The new address has no screen id in it, so the next start shows whether it always opens screen 578. A `data_stale` with `NO_RECOMMENDATION_FRAME` within 5 minutes of the start means it doesn't | Stage 2 live shift |
| SRW-P12 | **The process owner's OK for the watcher to write `Write_inhibit`** (management of change). It should cover what the PLC does with the value, how operators override it, and who is called when it is wrong | Before the first real write (stage 3) |
| SRW-P13 | **A watcher that is dead can't write `false`.** If its machine loses power, Node crashes hard, or the laptop sleeps while the value is `true`, batch starts stay blocked until it runs again. A timeout on the PLC side would cover this, but it needs a regular write, which was not chosen (SRW-D10). Decide: accept the risk, with an operator override (SRW-P12), or add a heartbeat | Stage 4 |
