# SELO-3 Recommendation Watcher — Process Flows and Requirements

| | |
| --- | --- |
| **Audience** | The engineering team and the product owner |
| **Status** | Approved 18 Dec 2026, stage 3 included. **Stage 3 (write `Write_inhibit`) built 18 Dec,** tested with a local fake page and gateway. It replaces the webhook. Not yet written to the real gateway: first the live shift in `log` mode (dry run), then the process owner's OK |
| **Source of truth** | The requirements below are the short form; the full tables are in [`SDLC.md`](SDLC.md) — update both together |

Cerebra's SELO-3 Process View shows a recommendation after the label **"Recommendation:"**, today *"Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization"*. The page asks Cerebra for fresh data every few seconds. The watcher keeps that page open in its own browser, reads each answer as it arrives, and sends an event when **the recommendation's text** changes:
- to a log file, one line per event;
- to the console.

From stage 3 it also writes the plant output **`Write_inhibit`**, through the gateway:
- `true` when the recommendation starts with "Inhibit";
- `false` for any other text;
- `false` whenever it can't see the recommendation: when it stops, when the sign-in ends, or after about 4 minutes without data.

It watches nothing else on the screen: not the alarm badges, not the tag values. In Cerebra it only reads: it never clicks, types or changes anything. `Write_inhibit` is the one thing it writes, anywhere. Names and numbers below are examples.

## 1. Process flows

### 1.1 The whole journey

```mermaid
sequenceDiagram
  participant Eng as Engineer
  participant W as Watcher
  participant P as Process View (the watcher's browser)
  participant C as Cerebra
  participant L as Log file
  participant G as Gateway (Write_inhibit)
  Eng->>W: npm run login (once)
  W->>P: Opens a visible browser on the Process View
  Eng->>P: Signs in with Microsoft and MFA
  Note over W: The sign-in is kept in the watcher's own browser profile
  Eng->>W: npm start
  W->>P: Opens the Process View again, without a window
  P->>C: The screen's setup (when the page loads)
  C->>P: Widgets and their texts, with the Recommendation frame
  loop Every 5.5 seconds, by the page itself
    P->>C: The live display state
    C->>P: Live labels and colours
    P-->>W: A copy of each answer
    W->>W: Works out the text after Recommendation, compares it with the last text, and works out the value
  end
  Note over W: First decision after the start: the text starts with Inhibit
  W->>G: POST true (stage 3)
  G->>W: 200 OK
  W->>L: inhibit_write true ok
  Note over W: Later the text changes, and no longer starts with Inhibit
  W->>L: recommendation_changed (one line)
  W->>G: POST false
  G->>W: 200 OK
  W->>L: inhibit_write false ok
```

### 1.2 How the parts connect

```mermaid
flowchart LR
  MS["Microsoft sign-in"] -.->|"once, by hand"| B
  subgraph WR["Watcher (one Node process)"]
    B["Its own browser, on the Process View"] -->|"a copy of the setup and live answers"| X["Work out the recommendation's text and compare"]
  end
  B <-->|"the page's own requests"| C["Cerebra"]
  X --> L["Log file and console"]
  X -->|"true or false (stage 3)"| G["Gateway: Write_inhibit"]
  G --> K["Kepware and the PLC"]
```

- The page talks to Cerebra exactly as it does on an engineer's screen. The watcher adds no requests of its own to Cerebra.
- Every 10 minutes the watcher reloads the page, as an engineer pressing F5 would. That is how a new text in the screen's setup is seen. Before each reload it forgets what it knew about the page, so a reload that lands on another screen is never mistaken for the Process View.
- The gateway gets `true` or `false` only: never the page, the cookies or the sign-in.
- What the PLC does with `Write_inhibit` is outside these documents. The process owner decides it (SRW-P12).

### 1.3 Is it a change?

```mermaid
flowchart TD
  A["An answer from Cerebra arrives"] --> B{"The setup or the live answer?"}
  B -->|"Neither"| Z["Ignored"]
  B -->|"Setup"| C["Find the group with the label Recommendation, and the text next to it"]
  B -->|"Live"| D["Read the live labels"]
  C --> E{"Has a live answer come since the start?"}
  E -->|No| W["Wait for it, about 5 seconds"]
  E -->|Yes| F["The text shown: a live label if there is one, otherwise the setup text"]
  D --> F
  F --> G{"Seen before?"}
  G -->|No| H["recommendation_initial, kept as the starting point"]
  G -->|Yes| I{"Is the text different?"}
  I -->|No| N["Nothing sent"]
  I -->|Yes| J["recommendation_changed, with the old and new text"]
  J --> K["Kept as the new last text"]
```

- The recommendation is found by its label, "Recommendation:", not by a fixed id, so it is still found if the screen is rebuilt.
- Only the text counts. Where it came from (the setup or a live label) is in the event, but is not a change by itself.
- A setup answer without the frame (another screen) is not a change.

### 1.4 What is written to Write_inhibit (stage 3)

```mermaid
flowchart TD
  A["After every answer, and on data_stale, data_resumed, session_expired or a stop"] --> B{"Can the watcher see the recommendation?"}
  B -->|"No: data_stale, sign-in ended, or stopping"| F["Value = false"]
  B -->|"Not decided yet since the start"| N["Nothing written yet"]
  B -->|Yes| C{"Does the text start with Inhibit?"}
  C -->|Yes| T["Value = true"]
  C -->|No| F
  T --> D{"Already accepted by the gateway since the start?"}
  F --> D
  D -->|Yes| Q["Nothing sent"]
  D -->|No| E{"Mode"}
  E -->|log| G["inhibit_write, dry run: logged, nothing sent"]
  E -->|write| H["POST true or false to Write_inhibit"]
  H -->|"2xx"| OK["inhibit_write ok"]
  H -->|"Error or no answer"| R["inhibit_write failed, then retry after 1 s, 5 s, 30 s and every 30 s, always with the latest value"]
```

- "Inhibit" counts in any case: "INHIBIT operator…" is `true`. "Do not inhibit…" is `false`, because it doesn't start with it.
- The first decision after every start is always sent. After that, only a flip is sent: a new text that is still "Inhibit…" sends nothing.
- If the gateway is down while the value flips, only the latest value is sent when it is back. An old value is never sent late.
- A reload doesn't change the value. It changes only when the new page decides, or when the data has been missing for about 4 minutes.
- `log` mode makes the same decisions and logs them as a dry run. The live shift checks them against the screen before anything is written to the plant.

### 1.5 Signing in, and when the sign-in ends

```mermaid
flowchart TD
  A["npm run login"] --> B["A visible browser opens on the Process View"]
  B --> C["The engineer signs in with Microsoft and MFA"]
  C --> D["The Process View loads: the watcher keeps the profile and closes"]
  D --> E["npm start, without a window"]
  E --> F{"Lands on the Process View?"}
  F -->|Yes| G["Watching"]
  F -->|"No, on the Microsoft sign-in page for 30 s"| H["session_expired in the log, and false to Write_inhibit"]
  G -->|"Later, the page is sent to sign-in"| H
  H --> I["The watcher stops with exit code 2, and is not restarted"]
  I --> A
```

Microsoft decides how long a sign-in lasts. The watcher never types a password or an MFA code. A short pass through the sign-in page while the page signs in again by itself is not an ended sign-in.

### 1.6 When something goes wrong

| What happens | In the log | `Write_inhibit` (stage 3) |
| --- | --- | --- |
| No live answer for 2 minutes (page stuck, network blip) | Nothing yet. The watcher reloads the page | Keeps its value |
| Still nothing 2 minutes after the reload | `data_stale` (`NO_LIVE_DATA`), once. The watcher keeps reloading. `data_resumed` when data is back | `false`. The current value again when data is back |
| The page never shows the "Recommendation:" frame (`CEREBRA_URL` is the Cerebra home page, or a reload lands on another screen) | `data_stale` (`NO_RECOMMENDATION_FRAME`). The watcher never clicks, so the address must open the Process View itself | `false` |
| Cerebra is down or answers with errors | The same as no live answer. No recommendation event is ever made from an error page | `false` after about 4 minutes |
| An answer isn't JSON (an error page, or cut off) | Nothing. It is logged and skipped, and the last state is kept | Keeps its value |
| The sign-in has ended | `session_expired`, then nothing until an engineer runs `npm run login` and starts the watcher again | `false`, before the watcher stops |
| The gateway is down or answers with an error | `inhibit_write` `failed`, once. Reading and the log never stop | Retried after 1 s, 5 s, 30 s, then every 30 s, always with the latest value |
| The watcher stops cleanly (Ctrl+C, pm2 stop, browser closed, an error) | `watcher_stopped` | `false`, if the gateway answers within 10 s |
| The watcher restarts | `watcher_started`. Changes already logged are not logged again. A change made while it was down is logged once | The current value, once it sees the recommendation |
| The watcher's machine loses power, crashes hard or sleeps | Nothing: it can't write | **Keeps its last value** until the watcher runs again (SRW-P13) |
| Cerebra rebuilds the screen | Still found, by its label. If the label itself goes: `data_stale` (`NO_RECOMMENDATION_FRAME`) | `false` if the label goes |

## 2. Functional requirements

| ID | Requirement |
| --- | --- |
| SRW-FR-1 | Keeps the SELO-3 Process View open in its own browser, around the clock. The page's own requests bring the data |
| SRW-FR-2 | An engineer signs in once with Microsoft and MFA (`npm run login`). The watcher then reuses that sign-in without a window |
| SRW-FR-3 | Reads the screen's setup answer and its live display answer |
| SRW-FR-4 | Finds the recommendation by its label, "Recommendation:", and works out the text the screen shows: a live label if there is one, otherwise the setup text |
| SRW-FR-5 | Nothing else: alarm badges, tag values and other labels make no events |
| SRW-FR-6 | `recommendation_changed` when the text differs from the last text, with the old and new text |
| SRW-FR-7 | `recommendation_initial` the first time the recommendation is seen (can be switched off) |
| SRW-FR-8 | No repeats after a restart. A change made while the watcher was down is sent once |
| SRW-FR-9 | Every event goes to the log file (one JSON line) and the console |
| SRW-FR-10 | ~~Every event goes to a webhook~~. Replaced by FR-17 to FR-20: the watcher writes `Write_inhibit` itself |
| SRW-FR-11 | When the page stays on the Microsoft sign-in page for 30 s: `session_expired` and `false`, then the watcher stops with exit code 2 |
| SRW-FR-12 | No live answer (or no recommendation frame) for 2 minutes: the page is reloaded. Still so 2 minutes later: `data_stale`. When data is back: `data_resumed` |
| SRW-FR-13 | Discover mode lists every getData answer and saves each new version of it to disk, as received, to find where the recommendation is |
| SRW-FR-14 | Replay runs saved answers through the same steps, without a browser |
| SRW-FR-15 | `watcher_started` and `watcher_stopped`, so the log shows when nobody was watching |
| SRW-FR-16 | The page is reloaded every 10 minutes, so a new text in the screen's setup is seen |
| SRW-FR-17 | `Write_inhibit` is `true` when the recommendation starts with "Inhibit" (any case), `false` for any other text (stage 3) |
| SRW-FR-18 | `false` when the watcher can't see the recommendation: `data_stale`, `session_expired`, or a stop. The current value again after `data_resumed` (stage 3) |
| SRW-FR-19 | Written at the first decision after a start, then only on a flip. Retried until the gateway accepts it, with the latest value. `log` mode logs the same decisions as a dry run (stage 3) |
| SRW-FR-20 | Each page load starts fresh: before a reload, the watcher forgets the frame it knew, so another screen is never taken for the Process View (stage 3) |

## 3. Non-functional requirements

| ID | Requirement |
| --- | --- |
| SRW-NFR-1 | Read only in Cerebra: never clicks, types or changes anything there. The only write anywhere is `true` or `false` to `Write_inhibit` |
| SRW-NFR-2 | Quick: the event is written within 5 s of the answer that shows the change |
| SRW-NFR-3 | Once: the same change always has the same event id, so a repeat can be dropped |
| SRW-NFR-4 | Nothing missed while running: every setup and live answer is compared. Known limit: a change that comes and goes between two of the page's requests can't be seen |
| SRW-NFR-5 | The write never holds up reading: a slow or dead gateway doesn't delay the log |
| SRW-NFR-6 | Secrets stay local: the browser profile, `.env` and saved answers are never committed. Tokens and cookies are never logged or passed on |
| SRW-NFR-7 | No extra load on Cerebra: no requests of its own, one page, a reload every 10 minutes |
| SRW-NFR-8 | Recovers by itself (reload, resume from the saved state). It stops only when a person is needed (sign-in) |
| SRW-NFR-9 | Every rule has a test, on answers shaped like the real ones from stage 1 |
| SRW-NFR-10 | Traceable: every event, write and error is in the log file, with its time |
| SRW-NFR-11 | Fail-safe: `Write_inhibit` is `true` only while the watcher sees an "Inhibit" recommendation with fresh data. Known limit: a dead or sleeping machine can't write `false` (SRW-P13) |

## 4. What the watcher never does

- It never clicks, types or changes a setting in Cerebra.
- It never writes to Cerebra. In the plant it writes one thing only: `true` or `false` to `Write_inhibit` (stage 3).
- It never writes `true` unless it sees a recommendation that starts with "Inhibit", with fresh data.
- It never leaves `Write_inhibit` `true` when it stops cleanly, loses the sign-in or loses the data.
- It never sends an old value late: after a gateway outage, only the latest value is sent.
- It never writes anything in `log` mode or during a replay.
- It never sends a request to Cerebra itself. It only reads what the page already asked for.
- It never reports anything but the recommendation's text.
- It never logs the same change twice with a different event id.
- It never stores a password or an MFA code.
- It never passes cookies, tokens or the sign-in to the gateway or the log, and it never logs the gateway's token.
- It never makes a recommendation event, or decides a value, from an error page or a cut-off answer.

## 5. Example events

**The first time the recommendation is seen** (as the replay of the 18 Dec capture gives it)

```json
{
  "eventId": "c739440930d28b6dcb7e5f9797af588a",
  "type": "recommendation_initial",
  "ts": "2026-12-18T06:53:52.178Z",
  "watcher": "selo3-watcher",
  "endpoint": "/assetMonitoring/getHMISubsystemMetaData/",
  "key": "recommendation@578",
  "version": 1,
  "screenId": "578",
  "text": "Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization",
  "current": {
    "screenId": "578",
    "groupId": "149331",
    "text": "Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization",
    "source": "setup",
    "ocIds": ["135165"]
  }
}
```

**A change** (a made-up new text)

```json
{
  "eventId": "92a879dd11d82ae9e6633cd2fc9de42f",
  "type": "recommendation_changed",
  "ts": "2026-12-18T09:20:03.118Z",
  "watcher": "selo3-watcher",
  "endpoint": "/assetMonitoring/getHMISubsystemMetaData/",
  "key": "recommendation@578",
  "version": 2,
  "screenId": "578",
  "text": "Release starch mixing batch to pasteurization",
  "changes": {
    "text": {
      "old": "Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization",
      "new": "Release starch mixing batch to pasteurization"
    }
  },
  "previous": { "screenId": "578", "groupId": "149331", "text": "Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization", "source": "setup", "ocIds": ["135165"] },
  "current": { "screenId": "578", "groupId": "149331", "text": "Release starch mixing batch to pasteurization", "source": "setup", "ocIds": ["135165"] }
}
```

**`Write_inhibit` written** (stage 3, `write` mode, the first decision after a start)

```json
{
  "eventId": "7e1d4c2b9a8f40e3b5c6d7e8f9a0b1c2",
  "type": "inhibit_write",
  "ts": "2026-12-18T06:53:52.402Z",
  "watcher": "selo3-watcher",
  "value": true,
  "reason": "RECOMMENDATION",
  "key": "recommendation@578",
  "version": 1,
  "text": "Inhibit operator from starting next starch mixing batch to avoid excess production which will wait for pasteurization",
  "result": "ok",
  "status": 200,
  "attempt": 1
}
```

**The value the watcher would write, in `log` mode** (data lost for about 4 minutes)

```json
{
  "eventId": "e4a90b3c5d6f47a8b1c2d3e4f5a6b7c8",
  "type": "inhibit_write",
  "ts": "2026-12-18T10:04:00.035Z",
  "watcher": "selo3-watcher",
  "value": false,
  "reason": "NO_LIVE_DATA",
  "result": "dry_run"
}
```

**The page is not on the Process View**

```json
{
  "eventId": "5b2f0c9d8e7a41f3a6b1c2d3e4f5a6b7",
  "type": "data_stale",
  "ts": "2026-12-18T10:04:00.031Z",
  "watcher": "selo3-watcher",
  "reason": "NO_RECOMMENDATION_FRAME",
  "detail": "No \"Recommendation:\" frame on the page. Is CEREBRA_URL the Process View's own address?"
}
```

**The sign-in has ended**

```json
{
  "eventId": "3c9d1e7f0a2b4c5d8e6f7a1b2c3d4e5f",
  "type": "session_expired",
  "ts": "2026-12-19T02:40:00.031Z",
  "watcher": "selo3-watcher",
  "reason": "LOGIN_PAGE",
  "detail": "The Process View was sent to the Microsoft sign-in page. Run npm run login, then start the watcher."
}
```
