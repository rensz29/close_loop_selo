# SELO-3 Recommendation Watcher — Process Flows and Requirements

| | |
| --- | --- |
| **Audience** | The engineering team and the product owner |
| **Status** | Specified 18 Dec 2026, not built. Stage 0 (these two documents) is waiting for the owner's review |
| **Source of truth** | The requirements below are the short form; the full tables are in [`SDLC.md`](SDLC.md) — update both together |

Cerebra's SELO-3 Process View shows the line's closed-loop recommendations, for example *"Inhibit operator from starting next …"* (OC 135165). The page asks Cerebra for fresh data every few seconds. The watcher keeps that page open in its own browser, reads each answer as it arrives, and sends an event when a recommendation changes:
- to a log file, one line per event;
- to the console;
- to the closed-loop service, over a webhook.

The watcher only reads. It never clicks, types or changes anything in Cerebra, and it does not act on a recommendation: that is the closed-loop service's job. Names and numbers below are examples.

## 1. Process flows

### 1.1 The whole journey

```mermaid
sequenceDiagram
  participant Eng as Engineer
  participant W as Watcher
  participant P as Process View (the watcher's browser)
  participant C as Cerebra
  participant L as Log file
  participant S as Closed-loop service
  Eng->>W: npm run login (once)
  W->>P: Opens a visible browser on the Process View
  Eng->>P: Signs in with Microsoft and MFA
  Note over W: The sign-in is kept in the watcher's own browser profile
  Eng->>W: npm start
  W->>P: Opens the Process View again, without a window
  loop Every few seconds, by the page itself
    P->>C: getData?url=/assetMonitoring/…
    C->>P: The data for the screen
    P-->>W: A copy of the answer
    W->>W: Picks out each watched recommendation and compares it with the last one seen
  end
  Note over W: OC 135165 is different from last time
  W->>L: recommendation_changed (one line)
  W->>S: POST recommendation_changed
  S->>W: 200 OK
```

### 1.2 How the parts connect

```mermaid
flowchart LR
  MS["Microsoft sign-in"] -.->|"once, by hand"| B
  subgraph WR["Watcher (one Node process)"]
    B["Its own browser, on the Process View"] -->|"a copy of each getData answer"| X["Pick out recommendations and compare"]
  end
  B <-->|"the page's own requests"| C["Cerebra"]
  X --> L["Log file and console"]
  X -->|"webhook"| S["Closed-loop service"]
```

- The page talks to Cerebra exactly as it does on an engineer's screen. The watcher adds no requests of its own.
- The closed-loop service gets events only: never the page, the cookies or the sign-in.
- What the closed-loop service does with a recommendation is outside these documents.

### 1.3 Is it a change?

```mermaid
flowchart TD
  A["An answer from Cerebra arrives"] --> B{"getData, for a watched endpoint?"}
  B -->|No| Z["Ignored"]
  B -->|Yes| C{"Readable JSON?"}
  C -->|No| Y["Logged as unreadable, ignored"]
  C -->|Yes| D["Pick out every recommendation (OC) in it"]
  D --> E{"On the watch list?"}
  E -->|No| Z
  E -->|Yes| F{"Seen before?"}
  F -->|No| G["recommendation_initial, kept as the starting point"]
  F -->|Yes| H{"Any compared field different?"}
  H -->|No| N["Nothing sent"]
  H -->|Yes| I["recommendation_changed, with the old and new value of each field"]
  I --> J["Kept as the new last state"]
```

- A recommendation is compared with the last one seen **in the same kind of answer**. The same OC can appear in several answers with different fields.
- Fields that only change how a value is shown (for example the number of decimals) are never compared. The list is in [`SDLC.md`](SDLC.md) §4.2.
- An OC missing from one answer is not a change.

### 1.4 Signing in, and when the sign-in ends

```mermaid
flowchart TD
  A["npm run login"] --> B["A visible browser opens on the Process View"]
  B --> C["The engineer signs in with Microsoft and MFA"]
  C --> D["The Process View loads: the watcher keeps the profile and closes"]
  D --> E["npm start, without a window"]
  E --> F{"Lands on the Process View?"}
  F -->|Yes| G["Watching"]
  F -->|"No, on the Microsoft sign-in page"| H["session_expired, to the log and the webhook"]
  G -->|"Later, the page is sent to sign-in"| H
  H --> I["The watcher stops with exit code 2, and is not restarted"]
  I --> A
```

Microsoft decides how long a sign-in lasts. The watcher never types a password or an MFA code.

### 1.5 When something goes wrong

| What happens | What the closed-loop service sees |
| --- | --- |
| No watched recommendation read for 2 minutes (page stuck, network blip) | Nothing yet. The watcher reloads the page |
| Still nothing 2 minutes after the reload | `data_stale`, once. The watcher keeps reloading. `data_resumed` when data is back |
| Cerebra is down or answers with errors | The same as above. No recommendation event is ever made from an error page |
| An answer isn't JSON (an error page, or cut off) | Nothing. It is logged and skipped, and the last state is kept |
| The sign-in has ended | `session_expired`, then nothing until an engineer runs `npm run login` and starts the watcher again |
| The webhook is down or answers with an error | Nothing until it is back. Events are retried after 1 s, 5 s and 30 s, then kept in a failed-events file to send again. They are always in the log file, and reading never stops |
| The watcher restarts (crash, reboot, update) | `watcher_stopped` if it had time, then `watcher_started`. Changes already sent are not sent again. A change made while it was down is sent once, on the first answer after the restart |
| Cerebra changes the screen or the shape of its answers | Watched recommendations are no longer found: `data_stale`, as for missing data |

## 2. Functional requirements

| ID | Requirement |
| --- | --- |
| SRW-FR-1 | Keeps the SELO-3 Process View open in its own browser, around the clock. The page's own requests bring the data |
| SRW-FR-2 | An engineer signs in once with Microsoft and MFA (`npm run login`). The watcher then reuses that sign-in without a window |
| SRW-FR-3 | Reads every getData answer for the watched `/assetMonitoring/…` endpoints |
| SRW-FR-4 | Picks out each recommendation (operating characteristic, OC): its id, name, description and compared fields |
| SRW-FR-5 | A watch list of OC ids and/or a name pattern. Other OCs are ignored |
| SRW-FR-6 | `recommendation_changed` when a compared field of a watched OC differs from the last one seen, with the old and new value of each field that changed |
| SRW-FR-7 | `recommendation_initial` the first time a watched OC is seen (can be switched off) |
| SRW-FR-8 | No repeats after a restart. A change made while the watcher was down is sent once |
| SRW-FR-9 | Every event goes to the log file (one JSON line) and the console |
| SRW-FR-10 | Every event goes to the webhook, in order, with 3 retries. After that it goes to a failed-events file that can be sent again |
| SRW-FR-11 | When the sign-in has ended: `session_expired`, then the watcher stops with exit code 2 |
| SRW-FR-12 | No watched recommendation for 2 minutes: the page is reloaded. Still none 2 minutes later: `data_stale`. When data is back: `data_resumed` |
| SRW-FR-13 | Discover mode saves every getData answer to disk, as received, to find where the recommendation is |
| SRW-FR-14 | Replay runs saved answers through the same steps, without a browser |
| SRW-FR-15 | `watcher_started` and `watcher_stopped`, so the closed-loop service knows when nobody is watching |

## 3. Non-functional requirements

| ID | Requirement |
| --- | --- |
| SRW-NFR-1 | Read only: never clicks, types or changes anything in Cerebra |
| SRW-NFR-2 | Quick: the event is written within 5 s of the answer that shows the change |
| SRW-NFR-3 | Once: the same change always has the same event id, so a repeat can be dropped |
| SRW-NFR-4 | Nothing missed while running: every watched answer is compared. Known limit: a change that comes and goes between two of the page's requests can't be seen |
| SRW-NFR-5 | The webhook never holds up reading |
| SRW-NFR-6 | Secrets stay local: the browser profile, `.env` and saved answers are never committed. Tokens and cookies are never logged or passed on |
| SRW-NFR-7 | No extra load on Cerebra: no requests of its own, one page |
| SRW-NFR-8 | Recovers by itself (reload, resume from the saved state). It stops only when a person is needed (sign-in) |
| SRW-NFR-9 | Every rule has a test, on real answers saved in stage 1 |
| SRW-NFR-10 | Traceable: every event and error is in the log file, with its time |

## 4. What the watcher never does

- It never clicks, types or changes a setting in Cerebra.
- It never writes to Cerebra, the DCS or any control system.
- It never sends a request to Cerebra itself. It only reads what the page already asked for.
- It never sends the same change twice with a different event id.
- It never stores a password or an MFA code.
- It never passes cookies, tokens or the sign-in to the webhook or the log.
- It never makes a recommendation event from an error page or a cut-off answer.

## 5. Example events

The endpoint name and the `value` field are examples until stage 1 finds the real ones (SRW-P2).

**The first time OC 135165 is seen**

```json
{
  "eventId": "b1f4c8e2a9d34e57a0c6f1d2e3b4a5c6",
  "type": "recommendation_initial",
  "ts": "2026-12-18T06:02:11.204Z",
  "watcher": "selo3-watcher",
  "endpoint": "/assetMonitoring/getHmiParameters",
  "ocId": "135165",
  "key": "/assetMonitoring/getHmiParameters#135165",
  "version": 1,
  "deviceName": "Inhibit operator from starting next …",
  "current": { "deviceName": "Inhibit operator from starting next …", "value": 0 }
}
```

**A change**

```json
{
  "eventId": "7e0a95c3f2b14d68b9e1c0a4d5f6e7a8",
  "type": "recommendation_changed",
  "ts": "2026-12-18T06:14:03.512Z",
  "watcher": "selo3-watcher",
  "endpoint": "/assetMonitoring/getHmiParameters",
  "ocId": "135165",
  "key": "/assetMonitoring/getHmiParameters#135165",
  "version": 2,
  "deviceName": "Inhibit operator from starting next …",
  "changes": { "value": { "old": 0, "new": 1 } },
  "previous": { "deviceName": "Inhibit operator from starting next …", "value": 0 },
  "current": { "deviceName": "Inhibit operator from starting next …", "value": 1 }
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
