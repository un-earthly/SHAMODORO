# SHAMODORO — Full Panel, Route, Command & Wiring Spec

**Product:** Punishment-based Pomodoro timer with AI-generated Discord shame  
**Audience:** Code agent executing implementation  
**Stack:** Vanilla JS single-file web app + Firebase only (Hosting, Firestore, Cloud Functions, Auth) + Claude API  
**Scope discipline:** This is a weekend ship. Do not add frameworks, build steps, or features not listed here.

---

# 0. How to read this doc

- **Web app** = single `index.html`, vanilla JS, no framework. Its "pages" are **panels** toggled by state.
- **Backend** = Firebase only. No Express, no SQLite, no separately hosted bot process.
- **Discord bot** = Discord Interactions Endpoint pointed at one Cloud Function. No gateway, no persistent process, no `discord.js`.
- Treat the **Cloud Functions** section as the backend route map.
- Each block lists purpose, contents, states, data, and edges.

---

# 1. Product overview

You start a work session with a task title and a duration. Complete it and Claude quietly celebrates. Fail it — timer expires, you bail, or you close the tab — and Claude generates a shame message posted to Discord. Shame escalates the more you fail in a row. First success resets the streak.

## 1.1 Core state machine

```text
IDLE ──► PRE-START ──► RUNNING ──► SUCCESS   (user marks done)
            │                  └─► FAILURE   (timer expires / bail / tab closed / tab hidden > 30s)
            └─► IDLE  (cancel during pre-start — no penalty, nothing written)
```

- **PRE-START** is a short countdown (default 5s, configurable) before the clock commits. Cancelling here costs nothing and writes no Firestore document. This is the only no-penalty exit.
- Once PRE-START reaches zero the session is **committed**: a session document is created in Firestore with state `RUNNING`. From here, bailing counts as a FAILURE.
- `failStreak` increments on every FAILURE, resets to 0 on first SUCCESS.
- `winStreak` increments on every SUCCESS, resets to 0 on first FAILURE.
- Exactly one session may be PRE-START-committed or RUNNING at a time per user.

---

# 2. Architecture — Firebase only

```text
┌──────────────┐                ┌──────────────────────────────────────────┐
│  index.html  │                │                  Firebase                  │
│  browser /   │   Firebase     │  ┌────────────┐    ┌─────────────────────┐ │
│  mobile      │◄── Web SDK ───►│  │ Firestore  │    │   Cloud Functions   │ │
│              │                │  │ (truth)    │    │  generateMessage    │ │
│  - timer UI  │                │  └────────────┘    │  discordInteractions│ │
│  - heartbeat │                │  ┌────────────┐    │  cronTick           │ │
│  - viewState │                │  │  Auth      │    └──────────┬──────────┘ │
└──────────────┘                │  └────────────┘               │            │
                                 │  ┌────────────┐               ▼            │
       Discord Interactions      │  │  Hosting   │        ┌─────────────┐     │
       Endpoint POSTs slash ────►│  │ serves     │        │ Claude API  │     │
       commands to a function    │  │ index.html │        │ Discord API │     │
                                 │  └────────────┘        └─────────────┘     │
                                 └──────────────────────────────────────────────┘
```

## 2.1 What each Firebase piece does

| Piece | Role |
|---|---|
| **Firestore** | Single source of truth: settings, current session, session history, streaks, and the restoration snapshot. Shared by the web app and the Discord function. |
| **Cloud Functions** | All server logic: Claude calls, Discord posting, slash-command handling, watchdog, daily summary. The Claude key lives here, never in the browser. |
| **Cloud Scheduler** | Triggers the single `cronTick` function once per minute. Created automatically on deploy. |
| **Firebase Auth** | Single user. Google sign-in. The signed-in user owns all data. The Discord user ID is linked in settings so slash commands resolve. |
| **Firebase Hosting** | Serves `index.html`. Replaces the deleted `server.js` static role. |

## 2.2 Plan and scheduler facts

- Cloud Functions and Cloud Scheduler require the **Blaze (pay-as-you-go) plan**. The free Spark plan cannot deploy functions. For a single-user tool the monthly cost is effectively zero, but a billing card must be on file.
- Cloud Scheduler jobs cost $0.10/month each, with three jobs free per Google account. This spec uses exactly **one** scheduled function (`cronTick`), so scheduling is free.
- Scheduled functions use `onSchedule` from `firebase-functions/v2/scheduler`. The scheduler job is created automatically at deploy time.
- Minimum cron interval is 1 minute. Acceptable here: instant shame fires client-side; the cron is only a backstop for tab-close and crashes.

## 2.3 Removed vs the original SQLite design

`server.js` (Express) deleted. `bot.js` (discord.js gateway) deleted. `shamodoro.db` (SQLite) deleted. `discord.js` dependency dropped — replaced by `discord-interactions` for signature verification inside a function.

---

# 3. File structure

```text
shamodoro/
├── public/
│   └── index.html
├── functions/
│   ├── index.js
│   ├── lib/
│   │   ├── claude.js
│   │   ├── discord.js
│   │   ├── data.js
│   │   ├── streak.js
│   │   └── time.js
│   └── package.json
├── scripts/
│   └── register-commands.js
├── firebase.json
├── firestore.rules
├── firestore.indexes.json
├── .firebaserc
├── .env.example
└── README.md
```

---

# 4. Design tokens — terminal aesthetic

The app should feel like a system alert, not a friendly app. Dark, sharp, no rounded corners.

## 4.1 Colors

```css
:root {
  --bg:          #0a0a0a;
  --surface:     #111111;
  --border:      #1e1e1e;
  --red:         #ff2d2d;
  --red-dim:     #3a0000;
  --green:       #00ff88;
  --green-dim:   #003320;
  --yellow:      #ffd600;
  --yellow-dim:  #2a2000;
  --muted:       #444444;
  --text:        #e8e8e8;
}
```

## 4.2 Type

- **Bebas Neue** — logo, timer digits, streak counters, all display numbers.
- **Space Mono** — every other piece of text.
- Both from Google Fonts, loaded in `<head>`.
- Timer digits: `clamp(72px, 22vw, 160px)`.

## 4.3 Rules

- `border-radius: 0` on everything.
- All panels: `1px solid var(--border)`, `background: var(--surface)`.
- Scanline overlay using `repeating-linear-gradient`.
- Timer colors:
  - PRE-START → `--yellow`
  - RUNNING → `--red`
  - Last 60s → `--yellow`
  - SUCCESS → `--green`
- No transition longer than `120ms`.
- Buttons are square, uppercase, Space Mono.

## 4.4 Layout

- Single centered column
- `max-width: 520px`
- `margin: 0 auto`
- `padding: 24px 16px`
- Panels stacked vertically with `16px` gap
- Fully usable down to `360px`

---

# 5. Time model

Time is the spine of this app. Get it wrong and streaks corrupt.

## 5.1 Time is anchored to stored timestamps

- A RUNNING session document carries:
  - `startedAt`
  - `expiresAt`
  - `lastHeartbeat`
- Countdown is always derived:

```js
remainingMs = expiresAt.toMillis() - Date.now()
```

- Recompute every `250ms`
- Never use local decrement counters
- On reload:
  - Resume if still valid
  - Fail if expired

## 5.2 Heartbeat

- While RUNNING:
  - write `lastHeartbeat = serverTimestamp()` every 15 seconds

## 5.3 Next cron tick

```js
function nextCronTick(now = Date.now()) {
  return new Date(Math.ceil(now / 60000) * 60000);
}
```

Used for:
- Integrity status line
- Worst-case detection documentation

## 5.4 Worst-case detection guarantee

### Instant path
- timer expiry
- BAIL
- hidden > 30s

### Backstop path
- tab close
- browser crash

Worst-case detection:
- under ~75 seconds

---

# 6. State persistence and restoration (macOS-style)

The app keeps a continuously-updated snapshot so that crashes or forced closes restore exact UI state.

## 6.1 Two layers

1. Firestore offline persistence
2. `viewState` document

## 6.2 The `viewState` document

```text
users/{uid}/viewState
  - activePanel
  - draft
  - lastResolution
  - acknowledged
  - ui
  - lastSeenAt
  - updatedAt
```

## 6.3 Snapshot write cadence

- Every panel transition
- Debounced setup input changes
- Toggle changes
- Session resolution
- NEW SESSION reset

## 6.4 Restoration logic

1. Read user + `viewState`
2. Check active session
3. Restore failure if watchdog triggered
4. Restore previous panel
5. Restore UI collapse states
6. Update `lastSeenAt`

## 6.5 Hard rules

- PRE-START never restores
- `viewState` is presentation only
- Streaks never derive from `viewState`
- Corrupt `viewState` falls back safely

---

# 7. Web app — panel-by-panel spec

`index.html` is one document. Panels are toggled via `render(state)`.

## 7.1 Header

- `SHAMODORO` wordmark
- Fail streak
- Win streak
- Divider

## 7.2 Sign-in panel

- Google sign-in only

## 7.3 Session Setup panel

- Task title input
- Duration presets
- START button
- Draft autosave
- START enters PRE-START

## 7.4 Pre-start panel

- Countdown
- CANCEL allowed
- No writes until commit

## 7.5 Timer panel

- Huge timer
- Progress bar
- Integrity status
- DONE
- BAIL
- Heartbeat loop

## 7.6 Message panel

### FAILURE
- Shame message
- Recovery task

### SUCCESS
- Win message

### Additional rules
- GENERATING state
- WHILE YOU WERE GONE header
- NEW SESSION button

## 7.7 Session History panel

- Collapsible
- Last 10 sessions
- Stats row

## 7.8 Settings panel

Fields:
- DM webhook
- Channel webhook
- Discord user ID
- Summary time
- Pre-start seconds
- Timezone

---

# 8. Web app JS modules

| Module | Responsibility |
|---|---|
| `auth` | Firebase Auth |
| `state` | State machine |
| `session` | Session create/resolve |
| `timer` | Derived countdown |
| `heartbeat` | Heartbeat writer |
| `detectors` | Failure detection |
| `viewstate` | Snapshot restoration |
| `render` | UI render |
| `history` | History listener |
| `settings` | Settings CRUD |

---

# 9. Firestore data model and security rules

## 9.1 Collections

```text
users/{uid}

users/{uid}/current/session

users/{uid}/sessions/{sessionId}

users/{uid}/viewState
```

## 9.2 Security rules

- User only accesses own documents
- Sessions append-only from client
- Current session mutable
- Transactional streak writes

## 9.3 Indexes

Composite index:
- `startedAt desc`

---

# 10. Cloud Functions — backend route map

Region:
- `asia-south1`

## 10.1 `generateMessage`

Callable function.

Responsibilities:
1. Read streaks/settings
2. Build prompt
3. Call Claude
4. Post Discord webhook
5. Return message payload

## 10.2 `discordInteractions`

HTTP endpoint.

Responsibilities:
1. Verify Discord signature
2. Handle PING
3. Resolve linked user
4. Dispatch slash commands
5. Deferred responses for long tasks

## 10.3 `cronTick`

Runs every minute.

Responsibilities:
- Detect stale sessions
- Resolve failures
- Generate shame
- Daily summary generation

---

# 11. Discord slash commands

| Command | Action |
|---|---|
| `/start task minutes` | Start session |
| `/done` | Success |
| `/bail` | Failure |
| `/status` | Current status |
| `/streak` | Stats |

---

# 12. Claude integration

All Claude calls are server-side.

## 12.1 Model

- `claude-sonnet-4-20250514`

## 12.2 Shame tone by fail streak

| Fail streak | Tone | Visibility |
|---|---|---|
| 1-2 | Mild | DM |
| 3-4 | Sarcastic | DM |
| 5-6 | Roast | Public |
| 7+ | Apocalyptic | Public + mention |

## 12.3 Win tone

| Win streak | Tone |
|---|---|
| 1 | Quiet |
| 2-3 | Warm |
| 4-5 | Impressed |
| 6+ | Legendary |

## 12.4 Prompt inputs

### Shame
- task title
- fail streak
- completion %
- time of day
- failure reason

### Win
- task title
- win streak
- duration

### Daily summary
- all sessions

---

# 13. Discord webhook routing

- Two webhooks:
  - DM
  - Public channel

Routing:
- Fail streak 1-4 → DM
- Fail streak 5+ → Public
- Wins + summary → DM

---

# 14. Wiring — concrete data flows

## 14.1 Start a session (web)

```text
IDLE → PRE-START → create current/session → RUNNING
```

## 14.2 Resolve SUCCESS

```text
DONE → transaction → generateMessage → Message panel
```

## 14.3 Resolve FAILURE

```text
BAIL / expiry / hidden timeout
→ transaction
→ generateMessage
→ shame posted
```

## 14.4 Backstop failure

```text
heartbeat stops
→ cronTick detects stale
→ resolve failure
```

## 14.5 Discord command flow

```text
Discord → interaction endpoint
→ verify
→ transaction
→ Claude
→ webhook
```

## 14.6 Restoration flow

Uses section 6.4

---

# 15. Failure detection mechanics

| Failure mode | Detected by | Path |
|---|---|---|
| Timer expiry | timer module | Instant |
| BAIL | button | Instant |
| Hidden >30s | visibilitychange | Instant |
| Tab close | stale heartbeat | Backstop |
| Browser crash | stale heartbeat | Backstop |
| Expired while away | expiresAt | Backstop |

Rules:
- `visibilitychange` timer
- `beforeunload` best-effort only
- Resolution must be idempotent

---

# 16. Build order

1. Firebase project
2. Firebase init
3. HTML shell
4. Auth
5. State machine
6. Session create
7. Resolution logic
8. Restoration
9. Claude callable
10. cronTick
11. Discord interactions
12. Detectors
13. History/settings
14. Security + deploy

---

# 17. Setup and configuration

## 17.1 Function secrets

```text
CLAUDE_API_KEY
DISCORD_PUBLIC_KEY
DISCORD_APP_ID
DISCORD_BOT_TOKEN
```

Use:
```bash
firebase functions:secrets:set
```

## 17.2 Client config

Standard Firebase web config.

## 17.3 README must include

1. Claude API setup
2. Discord webhook setup
3. Discord app setup
4. Interaction endpoint
5. Discord user ID
6. Blaze plan note
7. Deploy instructions
8. Worst-case detection note

---

# 18. Done-definition

Feature ships only when:

- Happy path works
- All failure modes work
- Restore works
- Refresh has zero drift
- Draft survives reload
- PRE-START leaves zero trace
- No double resolution
- Streaks independent from `viewState`
- All slash commands work
- Security rules enforce isolation

---

End of spec. Hand to code agent.