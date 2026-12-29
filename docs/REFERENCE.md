# SwipeDuck developer reference

[Start here](../README.md) · [Integrations](INTEGRATIONS.md) · [Writing questions](ASKING.md) · [Security](../SECURITY.md)

## Standard

Standard retains its own six light and dark color schemes, plus the four-color editor.

| Scheme | Canvas (Light / Dark) | Primary CTA (Light / Dark) | Character |
|---|---|---|---|
| `01` Smoke | `#D6D6D6` / `#252525` | `#1B1B1B` / `#F2F2F2` | Neutral monochrome, `OKLCH C ≤ 0.002`. |
| `02` Sage | `#D0DBD5` / `#1A2320` | `#144B3C` / `#78D0B2` | Celadon mist & deep kiln green. |
| `03` Cobalt | `#CFD7E3` / `#1A202B` | `#1A427A` / `#89B8FA` | Misty slate & Prussian cobalt. |
| `04` Sand | `#DCD6CB` / `#221F1B` | `#573B1A` / `#E5BC7E` | Archival limestone & burnished bronze. |
| `05` Plum | `#D7D2E0` / `#201C28` | `#4A306D` / `#C4ACED` | Twilight sumi-violet. |
| `06` Ink | `#ECEBE8` / `#080809` | `#242329` / `#F5EFE6` | Obsidian and porcelain. |

### Custom colors

With **Standard** selected, pick **Custom** in Settings to paint the deck with exactly the colors you choose. Light and Dark are edited and saved **independently**, each from four core colors — **canvas**, **card**, **text**, and **accent** (the primary CTA) — entered with a color picker or as a hex code rendered **verbatim**. Every change previews instantly on the live deck, and a contrast badge shows the text-on-card ratio (`AAA` / `AA` / `低め`).

- **Opt-in WCAG Auto-Guard:** off by default. Turn it on to nudge text, secondary ink, and the CTA along their OKLCH hue until they meet WCAG 2.1 (text ≥ 7:1 on the card, secondary text ≥ 4.5:1, CTA label ≥ 4.5:1 and CTA ≥ 3:1 against the card).
- **Detail overrides:** an expandable **詳細 / Details** section lets you pin `border`, `optionBg`, `optionSelectedBg`, and `dockBg`; clear any override to fall back to the derived value.
- **Copy from preset & 1-tap reset:** start from any of the six schemes or restore defaults in one tap.
- **No flash on reload:** persisted and painted before first render by `public/skin-init.js`. Shareable via strict URL parameters (`?scheme=custom&mode=dark&canvas=000000&card=121216&text=F5F5F7&accent=FF8A00&guard=0`); malformed values are ignored.

Color scheme, light/dark tone, **JA / EN language**, text density, sound/haptics, arrival notifications, live connection status, test card dispatch, answer history, and the owner lexicon all live in the real-time **Settings Sheet** and switch instantly without a reload. The app mark is the left-facing **Kid Duckie 01** pixel-art duckie (18 px Light/Dark header mark, OS/app dark-synced PNG + `.ico` favicons, and opaque `#F4F1EA` warm-paper home screen icons).

---

## Card Anatomy and Safety Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/architecture-anatomy-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="../assets/architecture-anatomy-light.png">
    <img src="../assets/architecture-anatomy-light.png" alt="Diagram of the 3-layer card, the 0.65s hold guard, the 8s undo queue, the local security layers, the clarify and lexicon loop, and the multimedia viewer" width="100%">
  </picture>
  <br>
  <sub><b>FIG. 02</b> — Raw ask → 3-layer card → 0.65s hold guard → 8s undo → loopback + CSRF + shell-free CLI, with the clarify / lexicon loop and the multimedia viewer.</sub>
</p>

### Highlights

- **3-Layer Decision Cards, Code/Diff Blocks & Countdown**
  - **Question.** What needs deciding (`決めること`), what is blocked (`止まっている`), reassurance (`安心材料`), and inline glossary terms (`用語`) — lexicon entries stay visible even on tall cards.
  - **Collapsible command / code / diff blocks:** Pass structured `code: [{ label?, lang?, content }]` (up to 8 blocks) or Markdown fenced blocks (` ``` `) in `context`. Rendered as collapsible `<details>` blocks using strict text-only DOM nodes (`textContent`, never `innerHTML`) with subtle monochrome diff line styling and horizontal touch scroll that never commits the card.
  - **Live MCP countdown badge (`expiresAt`):** Asks with `expiresAt` or `timeoutSeconds` (and waiting `ask_owner` calls ≥ 5 s) display a live remaining-time pill on the card header, shifting to an urgent state in the final 60 seconds and showing explicit expiry. A card with `onTimeout` carries the pill on its "If no reply" line under the decision instead (see [Deadline defaults](#deadline-defaults-ontimeout)).
  - **Options.** Structured option rows (`01`–`04`) parsed from Japanese (`起きること:` / `Bot:` / `あなた:` / `戻せる` / `戻せない（理由）`) or English (`Effect:` / `Agent:` / `You:` / `Reversible` / `Irreversible (reason)`) detail lines — or passed directly as structured fields (`effect`, `agentDoes`, `youDo`, `reversible`, `why`).
  - **Layer 3 (On demand):** Full original report, complete option details, and external links via the **原文 / Original** sheet.
  - **Multi-step sequences (`2`–`N` questions):** Step through dependent questions (`問い 1 / N` → `N / N`) and submit all answers in one structured response.
  - **Multi-select (`multi: true`):** Set `multi: true` on `POST /api/inbox/asks` / MCP `ask_owner` (top level or per question, 2+ options) and the owner checks any number of options; a right swipe or the confirm pill sends the checked set as one answer, every other edge is a wall, and an irreversible option in the set goes through the hold sheet. Options keep the agent's order and only an explicit `recommended` is badged. Prompts that say so in words (`（複数選択可）`, `select all that apply`) start in multi mode too, and the owner can opt a single-select question into multi with a quiet `複数選択` pill. The answer stays backward compatible: `option: null`, `label: "A, B"`, plus additive `multi: true`, `options: number[]` (agent order), `labels: string[]` and `multiBy: "ask" | "hint" | "owner"`.
- **Four-Edge Swipe Model & Axis Arbitration**
  - **Options 1–4 on `→ ← ↑ ↓`:** Recommended (or first) option sits on right (`→`), followed by `←`, `↑`, `↓`. Options 5+ appear as tap rows.
  - **Safe walls & tall-card scrolling:** Edges without an option rubber-band back harmlessly. On tall scrollable cards, touch gestures arbitrate horizontal swipe vs. vertical native scroll after an 8 px dead zone (`|dx| > |dy| · 1.15`).
  - **Skip without deciding:** `< 1 / N >` moves to the next card without sending anything.
- **Safety-First Confirmation & 8-Second Undo Queue**
  - **Hold-to-confirm protection (0.65 s):** Any option marked irreversible (`戻せない` / `Irreversible` with a stated reason) activates hold-to-confirm across mouse, touch, and keyboard.
  - **8-second Undo window:** Decisions and comments enter a live countdown toast where **取り消す / Undo** cancels before any `POST` or CLI dispatch occurs, or **今すぐ送る / Send now** dispatches immediately. Switching away from a tab no longer prematurely flushes an active undo; returning visible reconciles the exact remaining timer.
- **Live Updates, History, and Settings**
  - **Live SSE (`GET /api/events`) + visibility refresh:** New inbox asks arrive immediately over SSE (and Orca queues poll a lightweight fingerprint every 10 s only while at least one client stream is open, or while an iPhone is subscribed to the optional Home Screen Web Push — see [iPhone Home Screen notifications](#iphone-home-screen-notifications)). Background refreshes diff-merge via `DeckState.sync()`, keeping your active card, selection, memo draft, sequence progress, and combo intact while never resurrecting undo-pending cards.
  - **App badge & optional notifications:** Updates the PWA app badge count automatically and optionally plays an arrival cue or triggers browser notifications (only after an explicit click on the Settings toggle).
  - **Answer History (`GET /api/history`):** Review recent decisions, clarifies, comments, and cancellations across Orca and Inbox from **Settings** or the **Queue Zero** screen (`history.json`, bounded to 500 records, `0600`). The media of the newest 10 answered questions overall **or** the newest 3 per bot (union; pictures, video, audio, PDF) stays viewable as thumbnails that open the card's fullscreen viewer; older media is deleted and the row says so (`SWIPEDUCK_HISTORY_MEDIA_KEEP_GLOBAL`, `SWIPEDUCK_HISTORY_MEDIA_KEEP`; bounded by 200 MiB total and 500 entries).
  - **Settings live status, 1-tap Test Card & JA/EN toggle:** Inspect live status for `Orca`, `汎用受信箱 / Inbox`, and SSE (`ライブ接続中 / Live`), dispatch a harmless sample card via `POST /api/test-card`, and toggle **日本語 / English** live without reloading.
- **Lower Thumb-Zone Controls & Clarify Voice Input**
  - **分からん / Unclear (Clarify):** Send structured feedback — one or more reasons (`term`, `visual`, `why`, `access`, `consequence`, `verify`, `discuss`, `remix`, `reframe`), and for `visual` how to show it. The agent gets one step per reason and a request for a new card. With `discuss`, it shares its view in chat and sends a card with its recommendation, trade-offs and choices without waiting for a reply. You can also dictate a note with the **Web Speech API** (using the JA/EN UI locale) and add words to your glossary (`lexicon.md`).
  - **コメント / Comment Drawer:** Attach a memo (`メモとして添える`) that combines quick replies + text on your next decision, or reply directly with quick replies, text, or voice dictation.
  - **定型文 / Prompts (quick replies):** One tap adds a whole instruction — cut the plan down, look for blindspots, or polish the UI. Five are built in; you can hide any of them and add up to 24 of your own (heading ≤ 32 characters, instruction ≤ 600). Tap **定型文 / Prompts** at the end of the row to read them in full, add, edit, delete, or hide. Your list is saved on the server, so your phone and computer show the same one. The Unclear sheet uses the same list.
- **Built-in Official AI Agent Icons & Orca Avatars**
  - 26 official brand mark sets (52 Light/Dark SVGs) covering all 27 supported tools — organized by brand family (**Google**: `Google Antigravity` / `agy`, `Google Gemini CLI`; **Anthropic**: `Claude Code`, `Claude Desktop`; **OpenAI**: `OpenAI Codex`, `OpenAI / ChatGPT` & `OpenAI Dots`; **Editors & xAI**: `Cursor` / `Grok Build`, `Grok Bot`, `Grok`; **Personal / Cloud**: `Meta Muse`, `Hark` / `Hark Pro`, `Devin`, `OpenClaw`, `Hermes`; **Orchestrators**: `Orca`, `T3 Code`, `Conductor`; **Coding & Editors**: `OpenCode`, `GitHub Copilot`, `Zed`, `Amp`, `Factory` / `Droid`, `Kiro`, `Goose`, `Windsurf`, `Cline`) — automatically render as self-contained, sanitized 128×128 official SVGs tuned for both Light and Dark themes (`?theme=light|dark`, zero CDN fetches), while Orca custom bot avatars (`mascot:` / `upload:` / `emoji:`) always take precedence and unknown bots fall back to deterministic pastel initial tiles.
  - Side-chat / session context appears as a clean `セッション: …` / `Session: …` pill; Unicode bot names (`BOT_NAME_RE`) work end-to-end.
- **Media and sound**
  - Single audio attachments render directly as an inline player (play/pause, timestamp, expand); single images/videos open fullscreen in one tap; multi-item attachments render in a horizontally scrollable strip with fullscreen horizontal flick, downward-flick dismiss, double-tap / pinch zoom (`1.0×`–`3.5×`), and rotation.
  - **Sound** includes the original bank and ten locally hosted stereo PCM banks, including Nocturne and Pixel. Override individual actions, mute any cue, or audition the 650 ms hold and confirmation together. The completion cue waits for the last successful delivery.

---

## Command line

Requires [Bun](https://bun.sh/) (`>= 1.2`). For PDF page preview rendering and running the full unit test suite (`tests/unit/pdf-render.test.ts`), install **Poppler** (`brew install poppler` on macOS, `sudo apt-get install -y poppler-utils` on Debian/Ubuntu).

```bash
git clone https://github.com/ximanuki/swipedeck.git SwipeDuck
cd SwipeDuck
bun install --frozen-lockfile
bun run build
bun src/cli.ts start                  # LIVE: HTTP Inbox + /mcp + Orca queue (when `orca` CLI is present)
bun run demo                         # separate, sample-only preview at 127.0.0.1:4178
bun src/cli.ts mcp                    # stdio MCP server (ask_owner / get_answer / list_asks / cancel_ask / get_lexicon / fill_lexicon_note / add_lexicon_word / react_chat)
bun src/cli.ts doctor                 # verify setup & print copy-pasteable MCP client snippets (no raw token)
bun src/cli.ts token                  # check ~/.swipeduck/inbox-token status
bun src/cli.ts qr [--url <url>]       # print a terminal QR for the sanitized server origin (auto-prefers SWIPEDUCK_PUBLIC_URL / Tailscale)
bun src/cli.ts demo-share [--port 4179] [--minutes 30]     # isolated 30-min LAN guest demo with QR (no Tailscale, zero live access)
bun src/cli.ts service <install|uninstall|restart|status>  # macOS LaunchAgent background service manager (--dry-run supported)
bun src/cli.ts hook <claude|exec|snippet>                  # fail-safe execution-approval bridge for Claude Code / CLI
```

`package.json` also registers `"bin": { "swipeduck": "./src/cli.ts", "swipedeck": "./src/cli.ts" }` so after linking (`bun link` or package install) you can run `swipeduck start`, `swipeduck mcp`, `swipeduck doctor`, `swipeduck token`, `swipeduck qr`, `swipeduck demo-share`, `swipeduck service`, and `swipeduck hook` directly. Equivalent npm/Bun scripts (`bun run start`, `bun run mcp`) remain available.

Open `http://127.0.0.1:4177/`. The UI always boots directly into LIVE and loads your queue immediately (never silently falling back to sample cards). With `SWIPEDUCK_DEMO=1` or `--demo`, the server answers every route from 8 synthetic demo cards and an in-memory lexicon without calling Orca or writing files.

### Unified Data Directory (`~/.swipeduck/`)

The paths below show a fresh installation. An existing `~/.swipedeck/` remains the active directory when it is the only one. New installations store state in `~/.swipeduck/` (override with `SWIPEDUCK_DATA_DIR`, created `0700`):

| File | Mode | Purpose |
|---|---|---|
| `~/.swipeduck/config.env` | regular (`≤ 64 KiB`) | Optional `SWIPEDUCK_*` and `SWIPEDECK_*` defaults read by `start`, `mcp`, `doctor`, and `token` (shell env vars always win). |
| `~/.swipeduck/inbox-token` | `0600` | 256-bit Bearer token minted on first start for `/api/inbox/*` and `/mcp`. |
| `~/.swipeduck/inbox.json` | `0600` | Pending and settled inbox asks (atomic temp file + rename). |
| `~/.swipeduck/agent-tokens.json` | `0600` | Per-agent access tokens: SHA-256 hashes, display prefixes, scopes, expiry, and the shared-token switch. Never plaintext. |
| `~/.swipeduck/metrics-events.jsonl` | `0600` | Zero-secret telemetry event log (`card_created`, `card_settled`, `delivery_dispatched`, `inbox_poll`; counts/enums/sizes only, size-rotated at 1 MiB). |
| `~/.swipeduck/history.json` | `0600` | Bounded (500 newest) answer history for Orca answers across restarts. |
| `~/.swipeduck/history-media/` | `0700` dir, `0600` files | Copies of the media of the newest answered questions (union of newest 10 overall and newest 3 per bot by default), stored as random `<32 hex><ext>` names with an `index.json`; older copies are deleted automatically. |
| `~/.swipeduck/chat-attachments/` | `0700` dir, `0600` files | Unified store for owner-uploaded chat and card-comment attachments (stored strictly as `<32 hex><ext>` + `index.json`, 200 MiB LRU cap, 30-day retention for referenced files, 24 h for unreferenced files). |
| `~/.swipeduck/rail-prefs.json` | `0600` | Bot rail order, hidden bots and per-bot custom name/picture. |
| `~/.swipeduck/quick-replies.json` | `0600` | Your own quick replies and the built-in ones you hid. An unreadable file is renamed to `quick-replies.json.unreadable-<timestamp>`, never overwritten. |
| `~/.swipeduck/rail-avatars/` | dir `0700`, files `0600` | Pictures uploaded in SwipeDuck for the bot rail (PNG/JPEG/WebP, ≤ 2 MiB each). |
| `~/.swipeduck/orca-avatar-copies/` | dir `0700`, files `0600` | Kept copies of pictures uploaded in Orca, named by the `upload:<hash>` in `bot.json` and served only while their bytes still match it. Shown when the file in `~/.orca/bots/<bot>/` goes missing; an unused copy is removed after 30 days. |
| `~/.swipeduck/web-push-state` | `0600` | Only with `SWIPEDUCK_WEB_PUSH_SUBJECT`: the VAPID signing key and the device subscriptions (push service endpoint and its `p256dh` / `auth` encryption keys; max 32). Never share or commit; a group/world-readable file or a symlink stops Web Push from starting, and Web Push refuses to start when the data directory is inside a git work tree. A first-release (v1) file is migrated in place with the same key. |
| `~/.swipeduck/lexicon.md` | `0600` | Persistent owner glossary Markdown. If a legacy `~/.agents/owner-lexicon/LEXICON.md` already exists (and `SWIPEDUCK_LEXICON_PATH` is unset), SwipeDuck reads and updates that file automatically with zero migration. |

### Development & Test Commands

```bash
bun run brand      # Render brand marks & lockups with local Chrome/Chromium (preserves hero-banner-*.png unless --legacy is passed)
bun run dev        # Build client bundle + watch server
bun run build      # Concat src/client/styles/*.css, generate icons, compute content hash, bundle JS, render index.html & sw.js
bun run typecheck  # Strict TypeScript check (tsc --noEmit)
bun test           # Run unit test suite (bunfig.toml sets root = "tests/unit"; same as `bun run test`, requires Poppler for PDF tests)
bun run test:e2e   # Run the main browser suites against isolated loopback fixtures
bun run mcp        # Start the stdio MCP server
```

E2E and unit tests use a temporary home and data directory. They ignore inherited `SWIPEDUCK_*` and `SWIPEDECK_*`, `ORCA_*` and `CODEX_*` settings, including server URLs and test filters. Browser tests use local Chrome/Chromium via `playwright-core`, ephemeral loopback servers or intercepted requests, and synthetic agents. Unit tests preload `tests/setup.ts` via `bunfig.toml`.

If Chrome or Chromium is outside the usual locations and PATH, pass its path explicitly. The runner forwards options to every suite, including child suites, and stops at the first failure.

```sh
bun tests/e2e/mobile.e2e.ts --SWIPEDUCK_CHROME=/path/to/chrome
bun run test:e2e -- --SWIPEDUCK_CHROME=/path/to/chrome
```

Use the same `--NAME=value` form for capture options such as `--SWIPEDUCK_SHOTS=0` or the mobile element-bounds adapter `--SWIPEDUCK_ELEMENTS_ADAPTER=/path/to/adapter.ts`. Application settings such as `SWIPEDUCK_URL` cannot override the test server.

---

## Connect Any AI Agent (MCP & HTTP Inbox)

With the default `SWIPEDUCK_PROVIDERS=auto`, `swipeduck start` always serves the **HTTP Inbox** (`/api/inbox/*`) and **Streamable HTTP MCP** (`/mcp`), and automatically adds the Orca queue when the `orca` CLI is installed.

On first start SwipeDuck mints `~/.swipeduck/inbox-token` (256-bit, `0600`). This **Bearer token** is completely separate from the browser CSRF token: neither credential can access the other's routes.

**1. Stdio MCP (`swipeduck mcp`).** Exposes 8 tools (`ask_owner`, `get_answer`, `list_asks`, `cancel_ask`, `get_lexicon`, `fill_lexicon_note`, `add_lexicon_word`, `react_chat`) and 1 resource (`swipeduck://lexicon`). The bridge reads `~/.swipeduck/inbox-token` directly so no secret needs to be placed in your agent config:

`react_chat` sets the single emoji on a message, replacing any previous reaction from either participant. Pass `action: "remove"` to remove your reaction. Supply `messageId` to target a specific message, or use the latest owner message in a single active channel. Specify `channel` when more than one conversation is active. The agent name can come from the authenticated token or `SWIPEDUCK_AGENT_NAME`.

The browser sends `{ agent, channel, messageId, emoji, action }` to `POST /api/agent/reaction` with the normal chat CSRF protection. An `add` sends one event with the target ID, excerpt and emoji. Undo within three seconds prevents the request. A duplicate add or a `remove` sends no event, and a `remove` does not withdraw an event that is still waiting. An Inbox agent that is not connected receives the event on its next poll. Closed, paused and offline chats show their reactions as read-only badges. Inbox clients should acknowledge each `events[].id` alongside message IDs in the next poll's `ack` array. Selecting your own emoji again removes it. Undo restores the previous badge. Older arrays use the last entry in insertion order and are normalized on the next ledger write.

`add_lexicon_word` adds one term with a plain explanation when the owner asks to add it or says they do not know it. If the term already exists, the tool returns `added: false` with its current state.

> **Universal 60 s / 120 s / 180 s MCP client timeout safety (Zed, Claude Code HTTP `/mcp`, Codex, Cursor, Grok Build, OpenCode, Cline, Windsurf, Antigravity, `@modelcontextprotocol/sdk`):** Prefer `ask_owner(..., wait: false, idempotencyKey: "<stable-key>")` to receive `askId` immediately, then call `get_answer({ askId, waitSeconds: 45 })` in a loop. Even with `wait: true`, a single RPC call blocks at most **45 s** (with 15 s `notifications/progress` heartbeats over stdio; override via `SWIPEDUCK_MCP_MAX_WAIT_SECONDS`, clamped `5..120`) while keeping the full card lifetime open on the phone (default **300 s** / 5 min, max 3600 s) and cleanly returning `{ status: "pending", askId, expiresAt, waitedSeconds, hint }` without cancelling the card. After any restart or timeout, call `list_asks({ session, status: "pending" })` (or `status: "all"`) to recover `askId` and check answers without creating duplicate cards.

```bash
claude mcp add swipeduck -e SWIPEDUCK_AGENT_NAME="Claude Code" -- bun /path/to/swipeduck/src/cli.ts mcp
codex mcp add swipeduck --env SWIPEDUCK_AGENT_NAME=Codex -- bun /path/to/swipeduck/src/cli.ts mcp
```

The bridge ends within 5 seconds once its client is gone (stdin closed or nobody reading stdout). A client that closed stdin and is still reading gets every finished answer first, however long it takes to read them; one that takes nothing for 2 seconds is not waited for. Cards already on the deck stay there. It never exits just because it is quiet.

**2. Streamable HTTP MCP (`/mcp`).** Connect directly to the running server without spawning a separate bridge process:

```bash
claude mcp add --transport http swipeduck http://127.0.0.1:4177/mcp \
  --header "Authorization: Bearer $(cat ~/.swipeduck/inbox-token)"
```

Run `bun src/cli.ts doctor` to print ready-to-paste stdio and Streamable HTTP configs for Claude Code, Codex, and Cursor (with a safe token placeholder). Full copy-paste setup guides for all **27 supported tools** — **1 Native** (`Orca`), **21 Local Direct MCP** (`Google Antigravity`, `Google Gemini CLI`, `Claude Code`, `Claude Desktop`, `OpenAI Codex`, `Cursor` / `Grok Build`, `Meta Muse` — local CLI stdio + Cloud/VM via private Tailscale Serve, `Devin`, `OpenClaw`, `Hermes`, `T3 Code`, `Conductor`, `OpenCode`, `GitHub Copilot`, `Zed`, `Amp`, `Factory`, `Kiro`, `Goose`, `Windsurf`, `Cline` — zero public URL or OAuth needed), and **5 Cloud Agents via Tunnel / Tailscale** (`Hark / Hark Pro` via private Tailscale Serve `tailnet only`, `Grok Bot`, `Grok`, `OpenAI / ChatGPT`, `OpenAI Dots` — with explicit `/mcp`-only HTTPS tunnel and token-hygiene requirements) — are in [docs/INTEGRATIONS.md](INTEGRATIONS.md).

**3. HTTP Inbox (`curl` / CI / Webhooks).**

```bash
TOKEN="$(cat ~/.swipeduck/inbox-token)"; [ -n "$TOKEN" ] && echo "token set"
curl -sS -X POST http://127.0.0.1:4177/api/inbox/asks \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agent":"BuildBot","title":"Release go/no-go","decide":"Ship v1.4 today?","question":"Ship it?","options":[{"label":"Ship","effect":"Publishes release","reversible":false,"why":"Published tags cannot be reused"},{"label":"Wait until tomorrow","reversible":true}]}'
curl -sS "http://127.0.0.1:4177/api/inbox/asks/<askId>/wait?timeoutMs=60000" -H "Authorization: Bearer $TOKEN"
```

**Auth column.** `Bearer`: the shared token or a per-agent token (`sd_ag_…`). A per-agent token needs the scope named in the row (`403 insufficient_scope` otherwise) and reaches only its own agent's data; the shared token names its agent itself and reaches all of it. `Browser guard`: allowlisted Host, and an allowlisted Origin if one is sent. `Browser CSRF`: the same plus a same-origin request and `X-SwipeDeck-Token`. `Browser admin`: `Browser CSRF` on every method including `GET`, and any request with an `Authorization` header is refused with `403 forbidden_auth`. With the inbox off (demo mode, LIVE off, or no inbox provider) `/mcp` and every `/api/inbox/*` route answer `403 inbox_disabled`.

| Endpoint | Auth | Returns |
|---|---|---|
| `POST /mcp` | Bearer + Host/Origin | Streamable HTTP MCP (JSON-RPC 2.0 single/batch → `200`, notifications → `202`); `GET /mcp` → `405`, `DELETE /mcp` → `200`. Tools run with the caller's own token, so the scopes and limits of the rows below apply. |
| `GET /api/inbox/health` | Bearer (`health`) | `{ ok, version, inboxPending, serverTime, activeThresholdMs, webhooks, agents }`. A per-agent token gets only its own entry in `agents`, its own `inboxPending`, and `authenticatedAgent` |
| `POST /api/inbox/chat` | Bearer (`chat`) | `{ action: "poll" \| "reply" \| "react", … }` receives messages and reaction events, sends replies and updates agent reactions (see [INTEGRATIONS.md](INTEGRATIONS.md) §4.3). With a per-agent token, another `agent`, another agent's `askId`, or an attachment it may not read is `403 agent_mismatch` |
| `POST /api/inbox/attachment` | Bearer (`chat`) | Upload one file (multipart field `file`) to attach to a chat reply. A file uploaded with a per-agent token belongs to that agent. |
| `POST /api/inbox/asks` | Bearer (`asks`) | `201 { ok, id, cardId, itemNumber, ask, warnings }` (supports structured `options[]`, `multi: true` (top level or per question; 2+ options), `code[]`, `expiresAt` / `timeoutSeconds`, `onTimeout` (`stop` \| `recommended` \| `renotify` \| `cancel`; see [Deadline defaults](#deadline-defaults-ontimeout)), `cancelOnTimeout`, and optional per-agent `idempotencyKey` deduplication across non-cancelled active & retained settled asks returning `200` with `deduplicated: true` — never `409`; a different question under the same key gets a `warnings` entry and the existing ask). A per-agent token files the card under its own agent; another `agent` is `403 agent_mismatch` |
| `GET /api/inbox/asks?status=pending\|answered\|cancelled\|all&session=&agent=&limit=&view=&fields=` | Bearer (`asks`) | `{ ok, asks }` newest-first (default `status=pending`; `answered` includes `answered`/`clarify`/`comment` and a recommended default applied at the deadline; `cancelled` = withdrawn by the agent or at the deadline; `session`/`agent` case-insensitive substring filters; integer `limit` clamped to `1..100`; optional `view=minimal\|standard\|full` and comma-separated `fields=...` project responses, with `view=minimal` compressing payloads by ~90% while omitted args stay 100% legacy). A per-agent token always gets only its own agent's cards, with or without `agent`; another `agent` is `403 agent_mismatch` |
| `GET /api/inbox/asks/:id?view=&fields=` | Bearer (`asks`) | `{ ok, status, ask }` / `404` for an unknown id; with a per-agent token, `403 agent_mismatch` for another agent's card (supports optional `view=minimal\|standard\|full` and `fields=id,status,answers,note,handling,answeredAt`; marks settled asks with `readBackAt` when resolution/answer data is exposed) |
| `GET /api/inbox/asks/:id/wait?timeoutMs=&view=&fields=` | Bearer (`asks`) | `{ ok, status, ask }` as soon as it resolves (default 60 s, max 120 s per call; supports optional `view` / `fields`). `404` and `403 agent_mismatch` as above, without waiting |
| `GET /api/inbox/metrics?window=7d\|all&agent=` | Bearer (`health`) | Zero-secret telemetry summary (counts, `settledByKind`, `settledByHandling`, `deliveryByMode`, polling `missRate`, `recordOnly.readBackRate`, `payloadBytes`, `byAgent`). A per-agent token sees only its own events; another `agent` returns `403 agent_mismatch` |
| `DELETE /api/inbox/asks/:id` | Bearer (`asks`) | Withdraws an unanswered card (`status: "cancelled"`) / `404` for an unknown id; with a per-agent token, `403 agent_mismatch` for another agent's card. `?reason=expired` records it as an expiry (`reason: "expired"`, `appliedDefault: { action: "cancel", requested: "cancel" }`); any other `reason` is `400` |
| `GET /api/inbox/attachments/:id` | Bearer (`asks` or `chat`) | Download an owner-uploaded comment/answer attachment (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`; `Content-Disposition: attachment` for text, SVG, Office, video, audio, and design files). A per-agent token can fetch only files it uploaded or the owner sent to it (`403 agent_mismatch` otherwise, `404` for an unknown id). |
| `GET /api/inbox/lexicon` | Bearer (`lexicon`) | Read owner lexicon (`{ ok, persistent, path, unknown, known, entries }`). One lexicon shared by all agents |
| `POST /api/inbox/lexicon` | Bearer (`lexicon`) | Add one explicitly requested unknown word with `{ word, note, source? }` (`201`). An existing word returns `409` with its current state. With a per-agent token, a `source` naming another agent is replaced by the token's own name |
| `PATCH /api/inbox/lexicon` | Bearer (`lexicon`) | Safe pending-only lexicon writeback (`{ word, note }` or `{ notes }` ≤ 50): fills `（言い直し待ち）` notes only without overwriting existing notes or adding words |
| `GET /api/inbox/lexicon/sync-status` | Bearer (`lexicon`) | State of the optional lexicon sync (enabled, running, last result, error and conflict counts). Shared by all agents, like the lexicon |
| `GET /api/inbox/clarify-events?status=&reason=&limit=` | Bearer (`clarify`) | Saved "分からん" records, newest first: `{ enabled, events, total }` (`status=open\|promoted\|dismissed`, `reason=term\|consequence\|context\|visual`, `limit` 1..200, default 50). A per-agent token (the `clarify` scope is off by default) sees only records of its own cards (`events` and `total`); the shared token sees all |
| `PATCH /api/inbox/clarify-events/:id` | Bearer (`clarify`) | Set `{ status, promotedRecordPath? }` on one record: `{ ok, event }` / `404`. For a per-agent token, a record of another agent is the same `404` as an unknown ID |
| `GET /api/summary?mode=live\|demo` | Browser guard | Lightweight pending + urgent summary (`topCards` ≤ 5, `pending` = every card worth a notification, `activeWork` ≤ 8, `Cache-Control: no-store`) for Android widgets/notifications & Web live monitor |
| `GET /api/connect-qr?url=` | Browser guard | Zero-dependency ISO QR SVG for the sanitized server origin only (`{ ok, url, svg, note, reachability, requiresTailscale, fallbackUsed }`). On Mac loopback, auto-resolves via `SWIPEDUCK_PUBLIC_URL` → `*.ts.net` / non-loopback `SWIPEDUCK_ALLOWED_HOSTS` → loopback; rejects disallowed hosts & credentials with `400 bad_url`. |
| `GET /api/demo-share/status` | Browser guard | Status of the isolated LAN guest demo share (`{ ok, active, url, svg, expiresAt, remainingSec, lanAvailable, note }`); `403 demo_share_disabled` in `--demo` mode. |
| `POST /api/demo-share/start` | Browser CSRF | Starts (or reuses) a strictly isolated LAN guest demo listener on `0.0.0.0` (1–60 min, default 30 min) with zero access to Orca, Inbox, lexicon, or media roots. |
| `POST /api/demo-share/stop` | Browser CSRF | Immediately stops the isolated LAN guest demo listener (`{ ok: true, active: false }`). |
| `POST /api/web-push` | Browser CSRF and an allowlisted HTTPS origin (or `http://localhost` / `127.0.0.1` / `[::1]`) | Enable or disable this device's Web Push subscription. Body `{ enabled, key, subscription: { endpoint, keys: { p256dh, auth } }, kinds?, platform? }` (the first release's `{ enabled, key, endpoint }` is still accepted). Enabling requires the current public key from `/api/health`. Returns `{ ok: true, id, stale }` (`id`: this device's opaque id; `stale`: the push service refused the server's credentials, so the device must subscribe again); `404` if disabled, `400` for an endpoint outside Apple / FCM / Mozilla / WNS or over 2 KiB, or invalid keys, `403 push_origin` for a non-HTTPS non-loopback origin (an origin outside the allowlist is refused earlier by the shared guard with `403 bad_origin` / `bad_host`), `409 push_key_changed` after a key change, `409 too_many_devices` beyond 32 devices. |
| `POST /api/notify/test` | Browser CSRF | `{ id }`: sends one fixed test notification to that enrolled device only (`404 unknown_device`, `404 push_disabled`). |
| `GET /api/notify/settings` | Browser admin | Read owner notification preferences (`{ ok, settings: { v: 1, showPreview, batchThreshold, batchMaxWaitMin, mutedAgents, updatedAt } }`). Defaults: `showPreview: false`, `batchThreshold: 1`, `batchMaxWaitMin: 30`, `mutedAgents: []`. Needs `X-SwipeDeck-Token` although it only reads. |
| `PUT /api/notify/settings` | Browser admin | Update owner notification preferences (full or partial patch; persisted atomically to `<dataDir>/notify-settings.json` with mode `0600`, symlink refused, corrupt JSON falls back to defaults). Never reachable with an agent Bearer token. `403 live_disabled` with LIVE off outside demo mode. |
| `GET /api/agent-tokens` | Browser admin | Masked per-agent tokens and policy (`{ ok, tokens, policy, legacyConfigured, legacyForcedByEnv, legacyDisabledByEnv, readOnly, corrupt, serverTime }`), never a token or hash. `corrupt: true`: the token store cannot be read, so `tokens` is empty and both kinds of token are refused until the owner runs the recovery command (see [INTEGRATIONS.md](INTEGRATIONS.md) §4.5). All `/api/agent-tokens*` routes return `403 live_disabled` in demo and non-LIVE mode |
| `POST /api/agent-tokens` | Browser admin | Issue a token: `{ agent, label?, scopes?, expiresInDays? }` → `201 { ok, token, record }`. `token` is the plain text, returned this once. `expiresInDays`: `1`..`3650`, or `null` (default) for no expiry. `429 token_limit` beyond 64 stored tokens (remove revoked ones first) |
| `POST /api/agent-tokens/:id/rotate` | Browser admin | `{ graceHours?, expiresInDays?, expectedPrefix? }` → `{ ok, token, record }`. `graceHours` (`0`, `1`, `6`, `24`, `72`, `168`; default `24`): how long the replaced token still works, never past its own expiry, and not at all if it has already expired. Only one replaced token is kept: rotating again during a grace period stops the older one at once. `expiresInDays`: as when issuing, counted from now; left out, the expiry stays as it is, and an expired token is `409 token_expired`. `expectedPrefix`: the `tokenPrefix` the caller saw; `409 token_changed` if the token has been replaced since. `409 token_revoked` for a revoked token |
| `POST /api/agent-tokens/:id/revoke` | Browser admin | Refuse the token, and an old one still in its grace period, at once (`{ ok, record }`) |
| `DELETE /api/agent-tokens/:id` | Browser admin | Remove a revoked token from the list (`409 must_revoke_first` otherwise) |
| `PUT /api/agent-tokens/policy` | Browser admin | `{ allowLegacyShared?, strictAgentBinding? }`: accept the shared token or not; refuse (default) or correct a foreign agent name on new cards and in chat. This and the four routes above change nothing and answer `503 store_readonly` while the store is locked (`readOnly`), `503 store_write_failed` if it cannot be written, and `409 store_changed` if the file was changed by something else since the start (restart to load it) |
| `GET /api/quick-replies` | Browser guard | Quick replies: `{ ok, quickReplies: { version: 1, hiddenBuiltIns: string[], custom: { id, label, prompt }[] }, readOnly }`. The demo and `SWIPEDUCK_LIVE=0` answer with the defaults and `readOnly: true`; the browser then keeps changes to itself. |
| `PUT /api/quick-replies` | Browser CSRF | Replace them. Body: the `quickReplies` object. `custom` holds ≤ 24 items; `id` is 1–64 of `A-Za-z0-9._:-` and not `builtin:*`; `label` ≤ 32 characters (blank: the first 18 of `prompt`); `prompt` is 1–600 characters. Line breaks are kept, other control characters removed. `hiddenBuiltIns` takes `builtin:` + `drop-or-subtract`, `blindspots`, `polish-ui-ux`, `minimal-first`, `report-incident`; the former `think-process` and `deeper-research` are accepted and dropped. Anything else that is invalid: `400 bad_quick_replies` and nothing is written. `403 read_only` in the demo or with `SWIPEDUCK_LIVE=0`. Other open pages get `quick_replies_changed`. |
| `GET /api/events` | Browser guard | Live SSE stream (`connected`, `queue_changed`, `ask_created`, `ask_renotify`, `ask_resolved` (with `reason: "expired"` when a deadline default settled it), `quick_replies_changed`, `ping`; max 32 clients) |
| `GET /api/history?limit=` | Browser guard | Recent answers across Orca & Inbox (`limit` 1..100, default 20) |
| `GET /api/outcome?requestId=` | Browser guard | Outcome of an answer by its optional idempotency key (`requestId` on `POST /api/decide` / `clarify` / `comment`, `^[A-Za-z0-9_-]{8,64}$`): `{ ok, state: sent \| inflight \| rejected \| failed \| unknown_after_send \| unknown, result?, status?, code?, message? }`. A retry with the same key replays the saved result (`replayed: true`) instead of sending twice; a key reused for another card or action is `409 request_id_conflict`. |
| `POST /api/test-card` | Browser CSRF | Dispatches one harmless sample card (`201 { ok, ask, cardId }`; `403 live_disabled` with LIVE off, `409 inbox_disabled` in demo mode or without an inbox) |

### Owner Attachments (Chat, Card Comment & Sequence Comment)

All owner-uploaded attachment flows (Agent Chat `/api/agent/attachment`, Card/Sequence Comment `/api/comment/attachment`, Inbox download `/api/inbox/attachments/:id`, Orca `--file` forwarding, and History Detail) share one strict allowlist, zero-dependency magic-byte/structure verifier, and per-category size cap (up to 6 attachments per message/comment):

| Category | Extensions | Max Size | Validation | Client UI & HTTP Delivery |
|---|---|---|---|---|
| Raster images | `.png`, `.jpg`, `.jpeg`, `.webp` | 15 MB | Magic bytes (`PNG`, `JPEG`, `RIFF/WEBP`) | Inline thumbnail + fullscreen viewer; `nosniff`, sandbox CSP |
| PDF | `.pdf` | 15 MB | `%PDF-` header (offset 0 or after UTF-8 BOM) | File chip + zero-dep page viewer; `nosniff`, PDF CSP |
| Text | `.txt`, `.md`, `.json`, `.csv`, `.tsv`, `.yaml`, `.yml` | 2 MB | Strict UTF-8, zero NUL bytes | File chip + XSS-safe `textContent` modal; `text/plain; charset=utf-8`, `Content-Disposition: attachment`, `nosniff`, sandbox CSP |
| Office OpenXML | `.docx`, `.xlsx`, `.pptx` | 15 MB | ZIP local header (`PK\x03\x04`) + EOCD/Central Directory check without full inflation (`[Content_Types].xml` + `word/` / `xl/` / `ppt/`, bomb & truncation guards; rejects renamed generic `.zip`) | Non-inline download chip; `Content-Disposition: attachment`, `nosniff`, sandbox CSP, `Cache-Control: no-store` |
| SVG | `.svg` | 2 MB | Strict UTF-8, zero NUL bytes, root `<svg` tag, rejects `<!ENTITY` (XXE), HTML, and binary spoofs | **Always non-inline `SVG` download chip** (never rendered in `<img>`, `<object>`, `<embed>`, `<iframe>`, or `innerHTML`); `Content-Disposition: attachment`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` |
| Video | `.mp4`, `.mov`, `.webm` | 50 MB | Container header (`ftyp` for MP4; `ftyp`/`moov`/`mdat`/`wide`/`free` for MOV; EBML + `webm` for WebM) | Non-inline download chip; `Content-Disposition: attachment`, `nosniff`, sandbox CSP, `Cache-Control: no-store` |
| Audio | `.mp3`, `.m4a`, `.wav` | 15 MB | `ID3` or valid MPEG frame sync (MP3); `ftyp` (M4A); `RIFF` + `WAVE` (WAV) | Non-inline download chip; `Content-Disposition: attachment`, `nosniff`, sandbox CSP, `Cache-Control: no-store` |
| Design | `.ai`, `.psd` | 50 MB | `%PDF-` or `%!PS-Adobe-` (AI); `8BPS` version 1/2 (PSD) | Non-inline download chip; `Content-Disposition: attachment`, `nosniff`, sandbox CSP, `Cache-Control: no-store` |

Executable, web-script, HTML, and generic archive formats (`.exe`, `.html`, `.htm`, `.js`, `.sh`, `.zip`, and any spoofed magic bytes) are rejected with `415` before disk writes, and oversized files are rejected with `413` per category cap before disk writes.

| Inbox limit | Why |
|---|---|
| 200 pending inbox cards (`429` beyond) | Prevents runaway loops from burying real human decisions. |
| 500 settled inbox records / 500 history records | Bounds store size on rewrite; pending asks are never dropped. `idempotencyKey` deduplication is scoped per agent and holds across pending and retained settled asks (last 500). |
| 120 s per HTTP wait call (default 60 s) | Stays under proxy/client idle timeouts; MCP long-polls in 15 s slices (`notifications/progress` heartbeat). |
| `ask_owner` default `timeoutSeconds` 300 s (5 min card lifetime, max 3600 s); single-RPC wait capped at 45 s (`SWIPEDUCK_MCP_MAX_WAIT_SECONDS` 5..120) | Safely below 60 s, 120 s, and 180 s MCP client cutoffs; returns `{ status: "pending", askId, expiresAt, waitedSeconds, hint }` cleanly while the card stays open. Continue with `get_answer({ askId, waitSeconds: 45 })` or recover via `list_asks`. |
| Card deadline: `timeoutSeconds` max 3600 s on MCP `ask_owner`, `expiresAt` / `timeoutSeconds` up to 7 days on HTTP (raised to at least 5 s ahead) | The MCP 3600 s cap is kept because `ask_owner` with `wait: true` ties the card lifetime to the call it is waiting in. A longer deadline is still possible over MCP: send `expiresAt` (epoch ms), which is passed through and capped at 7 days like HTTP. |
| Title 200 chars · 8 questions · 12 terms · 8 code blocks | Keeps mobile cards scannable and predictable. |

### Deadline defaults (`onTimeout`)

A card with a deadline (`expiresAt` / `timeoutSeconds`) may say what happens if the owner does not reply in time. Without `onTimeout` nothing changes: the countdown runs out and the card **keeps waiting** on the deck.

| `onTimeout` | At the deadline | `status` | `resolution` |
|---|---|---|---|
| *(absent)* | Nothing; the card keeps waiting | `pending` | `null` |
| `"stop"` | The card leaves the deck; the agent stops this work | `cancelled` | `reason: "expired"`, `appliedDefault: { action: "stop", requested: "stop" }` |
| `"recommended"` | Answered with each question's recommended option, only when it says `reversible: true`; otherwise stops | `answered` | `via: "default"`, `held: false`, `answers`, `reason: "expired"`, `appliedDefault: { action: "recommended", requested, answers }` |
| `"cancel"` (= `cancelOnTimeout: true`) | The card is withdrawn | `cancelled` | `reason: "expired"`, `appliedDefault: { action: "cancel", requested: "cancel" }` |
| `"renotify"` | Sends one reminder push notification (`reminder: true`, `renotify: true`, `urgency: "high"`) and keeps the card pending (`renotifiedAt` recorded so it never loops, even across restarts) | `pending` | `null` (`renotifiedAt` set on ask view) |

- **No new status names.** Old clients keep branching on `answered` / `cancelled`; new clients read `resolution.reason` and `resolution.appliedDefault`. A settled record written before this field (no `reason`) reads as an ordinary withdrawal.
- **`"recommended"` is refused with `400 bad_on_timeout`** unless every question carries an explicit `recommended` (the implicit "first option" on the card does not count), and on cards that hide their recommendation (`creative-review` links). A card without options is refused too.
- **Only an option marked reversible goes ahead by itself.** The deadline applies a recommended option only when it says `reversible: true` (or `戻せる` / `Reversible` in `detail`). Without that mark the ask is still accepted, with a warning, and the deadline runs `"stop"` instead: `appliedDefault: { action: "stop", requested: "recommended", instead: "reversible_unconfirmed" }`; the card's line says it stops, not that it goes ahead (`TIMEOUT_AUTO_APPLY = "explicit_reversible"` in `src/server/inbox.ts`).
- **An option that cannot be undone is never applied without the owner,** even with `reversible: true`: the ask is accepted with a warning and the deadline runs `"stop"` instead: `appliedDefault: { action: "stop", requested: "recommended", instead: "irreversible" }`. Irreversible means `reversible: false`, the `戻せない` / `Irreversible` detail grammar, a `why`, or words such as 取り消せない・元に戻すことはできません・取り消しはできません・永久に削除されます・取り返しがつかない・元に戻せなくなります・後戻り不可・irreversible・can’t be undone・isn’t reversible・permanently deletes in any field of the option (label, `detail`, `effect`, `cons`, …; Japanese is read with spaces and line breaks removed, English with curly apostrophes straightened). `reversible: "unknown"` never overrides any of these.
- An Erabo card that needs the owner's own choice (`requireExplicit`, `preselect: false`, a `riskNote`, or an option whose `reversible` is not `true`) refuses `"recommended"` with `400 bad_on_timeout`.
- **A last-moment answer wins.** The client holds an answer for a short undo window before sending it, so a `"recommended"` default that applies an option runs `INBOX_TIMEOUT_GRACE_MS` (10 s) after `expiresAt` (one that stops instead runs at `expiresAt`, like `"stop"`); an answer that arrives in between is accepted as usual. Pending asks with `onTimeout` show when their default runs as `defaultAt` (epoch ms). On cards with `onTimeout` the client shortens its undo window to min(8 s, time left − 1 s) and sends at once under 1 s. An answer that still arrives after the default is refused with `409 expired_default` (the recommended option was applied) or `409 expired_stopped`, and the owner is told which option went ahead and that their answer did not arrive. MCP `ask_owner` may return `pending` right after the deadline while the grace runs; its text says to read the result with `get_answer`.
- `onTimeout` without any deadline is dropped with a warning. `cancelOnTimeout: true` together with a different `onTimeout` is `400`.
- The card shows one line right under the decision: `返事がなければ: <default>` with the deadline (`12/18 10:00`) and the countdown on the same line; on narrow screens the deadline and countdown move to the next row. Option names longer than about 40 characters are cut with "…" on this line (the option itself shows the full name). Cards without `onTimeout` keep the countdown beside the agent name.
- The history keeps one line per expiry (`期限切れ・推奨案で進行: B`, `期限切れ・止める（未回答）`, `期限切れ・取り下げ（未回答）`, `期限切れ・止める（推奨案は取り消せないため適用せず）`).
- MCP `get_answer` / `ask_owner` results carry `reason`, `appliedDefault`, `onTimeout` and (while pending) `defaultAt`; `list_asks` accepts `status: "cancelled"`. MCP `cancelOnTimeout: true` with a `timeoutSeconds` under 5 s (no server deadline) also records `reason: "expired"` (`DELETE /api/inbox/asks/:id?reason=expired`).
- The live stream's `ask_resolved` event carries `reason: "expired"` for a deadline default.
- If writing the store fails while applying a default, the ask stays pending and the sweep backs off (1 s doubling to 60 s) for every kind of default.

### Token-Saving Projections, Zero-Token Options & Metrics

- **Response projection (`view` / `fields`):** Both HTTP (`GET /api/inbox/asks`, `GET /api/inbox/asks/:id`, `/wait`) and MCP (`get_answer`, `list_asks`) accept optional `view: "minimal" | "standard" | "full"` and `fields` (comma-separated in HTTP, string array in MCP). Omitting both keeps the full HTTP payload backward-compatible; `view: "minimal"` returns only the core status/answer/note/handling/timestamp fields (~90% smaller). Over MCP, `content[0].text` no longer appends a duplicate formatted JSON block by default (only explicit `view: "full"` includes it), `view: "standard"` drops verbose `summary`/metadata bloat, and `view: "minimal"` emits a 1–2 line summary alongside projected `structuredContent`.
- **Zero-token record-only options (`wake` / `onSelect`):** Individual options on Inbox / MCP (`POST /api/inbox/asks`, `ask_owner`) accept optional `wake: "default" | "immediate" | "none"` and `onSelect: "none" | "done"`. When the owner selects a `wake: "none"` option on an Inbox card with **no** `note`, **no** per-question free comment, and **no** `comment` / `clarify`, the ask settles with `handling: "record_only"` (and optional `onSelect: "done"`), displays a localized 1-line receipt and History pill, and sets `readBackAt` when later read back with answer/resolution data (or via `agent`-scoped `list_asks`). **Safety guard:** attaching a `note`, sending a `comment`, or requesting `clarify` always upgrades `handling` to `"action_required"`. Orca keeps its usual handoff and chat watch for these legacy hints. Use an explicit option action for local execution.
- **Zero-secret telemetry (`GET /api/inbox/metrics`):** Server events (`card_created`, `card_settled`, `delivery_dispatched`, `inbox_poll`) are logged to `<dataDir>/metrics-events.jsonl` (override with `SWIPEDUCK_METRICS_PATH`; mode `0600`, size-rotated at 1 MiB, graceful in-memory fallback on invalid path) using only timestamps, enums, integer counts/sizes, booleans, and sanitized agent names — never card text, notes, paths, or tokens. Query `GET /api/inbox/metrics?window=7d|all&agent=<name>` with the Inbox Bearer token.

### Explicit option actions

Set `options[i].action` on HTTP asks or MCP `ask_owner`. A choice like `{"label":"Finish","action":{"id":"item_done","itemId":12,"expectedVersion":8}}` binds exactly one operation. Labels have no effect on execution. Unknown IDs and command fields are rejected. Treat the Inbox token as authority to **propose** these actions. The owner confirms each one.

| ID | Fields and checks |
|---|---|
| `record_only` | Optional `onSelect` of `done` or `none`. Saves the answer locally. |
| `item_done` | Positive `itemId` and `expectedVersion`, optional `note`. The live item must match the version, be in `needs-you` and have no open or draft PR, live worker or active wait. |
| `item_cancel` | Same checks, plus required `reason`. |
| `item_wait` | Same identifiers and status, no live workers, required `note`. The write includes the expected version. |
| `gh_pr_merge` | `repo` as owner/repo, positive `prNumber`, 40-hex `expectedHeadSha`, optional `method` (`squash` by default, `merge` or `rebase`) and `deleteBranch` (default false). Requires a hold, an open non-draft clean mergeable PR at that commit, no changes requested, and completed checks with success, neutral or skipped results. The merge pins the commit. |
| `preset_runbook` | Server-defined `presetId`, optional string map `params`, and `expectedVersion` or `expectedHeadSha` for the configured check. |

Item notes and reasons are single lines of 1–200 characters. Orca options may omit the item and version to use the current card and its loaded version. Bare Orca `action:item_cancel` and `action:item_wait` record a fixed explanation of the owner’s request. Supply an explicit reason or note when available. A standalone detail segment also works, such as `Effect: Close / action:item_done(item=12,version=8)`, `action:item_wait(note=Await CI)`, `action:item_cancel(reason=Duplicate)`, `action:record_only`, `action:gh_pr_merge(repo=acme/widget,pr=77,sha=0123456789abcdef0123456789abcdef01234567)` or `action:preset_runbook(preset=report)`. Separate segments with a newline, ` / ` or `／`.

Only the server reads `<dataDir>/action-presets.json` or `SWIPEDUCK_ACTION_PRESETS_PATH`. Restrict write access to the operator. An example registry follows.

```json
{"presets":[{
  "id":"report", "label":{"ja":"集計","en":"Report"}, "irreversible":true,
  "timeoutMs":10000, "command":"/opt/tools/report", "argsTemplate":["--team={{team}}"],
  "paramsSchema":{"team":{"pattern":"^[a-z]+$","maxLength":24,"required":true}},
  "preflight":{"type":"itemVersion","itemId":12}
}]}
```

Use a trusted absolute executable or the binary name `orca` or `gh`. Each argument stays one argument. Presets without parameters may omit `paramsSchema`. Every placeholder and supplied parameter must be declared. Patterns match the whole value and support literals, a single repeated character or class, and literal alternatives. Leading dashes require `allowLeadingDash: true`. Execution is capped at 30 seconds. Omit `preflight` or use `itemVersion` as above or `{"type":"ghPrClean","repo":"acme/widget","prNumber":77}`. Irreversible presets require a hold. Set `SWIPEDUCK_ACTION_ALLOWED_REPOS` to a comma-separated list to restrict GitHub checks.

A note, comment, clarification, attachment, multiple picks or a multi-question card with side effects skips execution. Only all-record answers can settle a sequence locally. A deadline never runs commands. `actionOutcome.status` is `executed`, `escalated`, `fallback_preflight` or `fallback_error`. Only success sets `wakeTriggered: false` and `handling` to `action_executed` or `record_only`. Otherwise handle the original answer (`action_required`). Check live state after an error or timeout before taking further action. Reuse `requestId` on transport retries. Compact views omit duration, and full views include it.

The authenticated metrics response adds `actions` with `totalAttempted` (including escalations), `executedZeroWake`, `zeroWakeActionRate`, counts `byActionId`, `fallbackToWake` (preflight and error) and `escalatedToWake`. Both handoff groups include totals and counts `byReasonCode`. Action events store only ID, status, reason code, duration and wake flag alongside settlement metadata.

### `idempotencyKey`

- Scope: the declared agent name (case-insensitive) plus the key, over pending asks and the last 500 settled ones.
- A replay returns the newest **non-cancelled** ask with that key (`200`, `deduplicated: true`), whatever its status — an ask answered by a deadline default (`answered`) is matched too.
- **Cancelled asks are not matched**, including asks withdrawn at their deadline (`stop` / `cancel`). Re-sending the same key after that creates a new card.
- If the replayed content differs from the stored ask (title, text, questions, options, media, links, session, `doneMeans`, code, `onTimeout`, `priority`; the deadline itself is ignored), the existing ask is still returned — never `409`, for compatibility — and `warnings` says the new content was not used. Send a new key for a different question.

### Owner Notification Settings & Card Priority

- **Lock-screen preview (`showPreview`, default `false`):** When off, Web Push payloads and notification text contain only the sender name, waiting count, and oldest waiting age (`oldestWaitingSec`) — question titles, bodies, channel labels, reply excerpts, and attachments never leave the server in the push payload. When on, clipped titles and reply openings are included (attachments/URLs/paths are never included).
- **Batching (`batchThreshold`, default `1`; `batchMaxWaitMin`, default `30`):** When `batchThreshold >= 2`, normal cards wait until either `batchThreshold` eligible cards accumulate or `batchMaxWaitMin` minutes elapse from the first held card. Urgent cards (`priority: "high"`, irreversible options, cards near expiry, or `onTimeout: "renotify"`) bypass batching immediately and cancel any waiting timer. If all held cards resolve before the timer fires, the timer is cancelled and no empty notification is sent. Quiet Hours are intentionally omitted in favor of the phone's OS Do Not Disturb / Focus modes.
- **Card priority (`priority`: `"high"` | `"normal"` | `"low"`, optional, default `"normal"`):** `"high"` bypasses batching; `"low"` stays on the deck without ringing push notifications or counting toward batching. Invalid values return `400 bad_priority`.
- **Muted agents (`mutedAgents`, default `[]`):** Opt-out list matched case-insensitively (trimmed). Muted agents' cards and chat replies never trigger notifications or count toward batching, while remaining visible in the deck, chat, and Inbox API.
- **Known limitation:** Outbound Web Push requires the host machine running SwipeDuck (`127.0.0.1`) to be awake; notifications cannot be sent while the host is asleep.
- **Rollback / reset:** Delete `<dataDir>/notify-settings.json` (or reset values in Settings) to return immediately to safe defaults (`showPreview: false`, `batchThreshold: 1`, `batchMaxWaitMin: 30`, `mutedAgents: []`). Turning notifications off on a device never affects Inbox API, MCP, `onTimeout` deadlines, or persistent Agent Chat inboxes.

---

## Orca Integration and HTTPS for Mobile PWA

To triage live Orca bot queues (requires the local `orca` CLI):

1. Ensure the `orca` CLI is on your `PATH` (or set `SWIPEDUCK_ORCA_BIN`).
2. Keep SwipeDuck bound to loopback (`127.0.0.1:4177`) and expose it to your phone over **HTTPS** via a private tunnel (such as Tailscale Serve) or an authenticated HTTPS reverse proxy:

   ```bash
   # Example: expose local SwipeDuck over private HTTPS
   tailscale serve --https=8443 http://127.0.0.1:4177

   # Set your canonical public origin (automatically trusted in allowedHosts & used by Smart Live QR)
   SWIPEDUCK_PUBLIC_URL="https://my-mac.tail-example.ts.net:8443" bun src/cli.ts start
   ```

3. Open `https://my-mac.tail-example.ts.net:8443` on your phone (or scan **Settings → Connect phone via QR → My phone (Live)**) and install it as a PWA ("Add to Home Screen").

> **Tailscale & owner-device restriction for live mobile access:** The browser UI has no separate login screen, and **QR codes contain only the server origin URL (the QR code itself provides no authentication)**. Anyone who can reach the exposed live origin can read pending cards and submit decisions. Therefore, live mobile access must be limited strictly to **your own personal devices** — e.g. a private Tailscale tailnet where only your own devices are authorized (configure Tailnet ACLs if your tailnet is shared with other people) or an authenticated HTTPS reverse proxy. Never expose the browser UI (`/`) via public tunnels (Tailscale Funnel or Cloudflare Tunnel without `/mcp`-only path filtering + 404 catch-all).
>
> **Want to let a friend or guest try swiping without Tailscale?** Open **Settings → Connect phone via QR → Guest demo (Wi-Fi)** (or run `bun src/cli.ts demo-share [--port 4179] [--minutes 30]`). It launches a strictly isolated 30-minute LAN demo listener on your home Wi-Fi IP (`192.168.x.x` / `10.x.x.x` / `172.16.x.x`, excluding Tailscale CGNAT `100.64.0.0/10`) with **zero access** to Orca CLI, Inbox, Bearer tokens, `LEXICON.md`, `history.json`, or `SWIPEDUCK_MEDIA_ROOTS`, and auto-stops after expiry.
>
> **Why HTTPS matters on mobile:** Mobile browsers require a secure context (`https://` or `localhost`) for **PWA installation** (Service Worker registration) and **Web Speech API** microphone dictation. Never bind the live server directly to `0.0.0.0` on an untrusted or shared LAN — always terminate TLS behind a private owner-only tunnel or authenticated reverse proxy.

For writing agent questions that render cleanly in SwipeDuck's 3-layer format — including structured options, code/diff blocks, and the lexicon loop — see [docs/ASKING.md](ASKING.md).

---

## iPhone Home Screen notifications

Open the private HTTPS inbox in Safari and choose **Share → Add to Home Screen**. Leave **Open as Web App** enabled if shown. Launch from the icon. See the [Japanese setup guide](IPHONE.md).

**Experimental — not yet verified on a physical iPhone with Apple's push service.** Optional iOS/iPadOS 16.4+ alerts require `SWIPEDUCK_WEB_PUSH_SUBJECT` on the server. Set it to an operator contact such as `mailto:operator@example.com` (replace with your own address) or a public HTTPS contact URL and restart. This contact is disclosed to Apple's push service. Then enable **Arrival notifications** in Settings on the installed device. A page opened in a regular tab cannot subscribe on iOS.

While any device is subscribed, new Inbox/MCP asks and agent chat replies trigger a notification and the Orca poller keeps running without an open tab every 10 seconds (the same interval as an open tab): it lists bots and each bot's pending items, and reads details only for items whose revision changed (more bots mean more local `orca` calls per poll; `orca worktree ps` runs only while a tab is open). It establishes a baseline before reporting new pending requests. The server must remain online. Each notification is encrypted for the device (RFC 8291) and carries only the sender and the question title, or the sender and the first 80 characters of a reply, plus the ids that open that card or chat on tap. Alerts carry `TTL: 86400` and `Topic: card` / `chat`: the push service replaces an undelivered alert of the same kind and discards one it cannot deliver within 24 hours. Up to 32 devices can subscribe. Behind a reverse proxy that rewrites `Host`, open the allowlisted public HTTPS origin. Notifications are best effort and do not acknowledge a question, submit an answer, or resume a stopped agent session. The hosted and local sample decks never enroll devices.

## Standalone Android App (`android/`)

If you prefer a dedicated launcher icon, full-screen edge-to-edge display, and native Android voice recognition over installing a browser PWA, build the standalone Android wrapper APK under `android/` (minSdk 26 / targetSdk 36, Jetpack Compose Smoked Slate setup & offline screens, Kid Duckie 01 adaptive & monochrome themed launcher icon):

```bash
cd android
./scripts/build-apk.sh
# Optional: pre-fill a default server URL at build time without editing tracked files
# The Android build script retains its existing input. Forward the new variable at build time.
# SWIPEDECK_DEFAULT_URL="${SWIPEDUCK_DEFAULT_URL-${SWIPEDECK_DEFAULT_URL-}}" ./scripts/build-apk.sh
```

The build outputs `android/dist/swipedeck-android.apk` (requires JDK 21 and Android SDK platform 36.1).

- **First launch & health check:** Enter your SwipeDuck server URL (`https://…` or private loopback/LAN/Tailscale `http://…`); the app verifies `GET /api/health` before opening the full-screen deck.
- **Change server anytime without chrome clutter:** Long-press the SwipeDuck launcher icon and choose **サーバー設定 / Server URL**.
- **Native Android dictation & theme sync:** Exposes an origin-verified `SwipedeckAndroid` bridge so **Comment** and **分からん (Clarify)** voice buttons work via `RecognizerIntent.ACTION_RECOGNIZE_SPEECH` even when WebView omits `SpeechRecognition`, and Android status/navigation bar contrast tracks Light / Dark switches live.
- **Version line:** Near the end of the settings sheet, the version line shows the app version next to the web build (a browser shows the web build only). The page reads it through `SwipedeckAndroid.getAppVersion()`, which answers the deck's own origin only; v0.6.0 and earlier, which have no such method, are recognised by the bridges they do have.
- **Notifications:** The page cannot switch the app's notifications, so the app shows no notification switch, only a button that opens the app's own settings. It leaves out **Batch pending cards** as well: the app builds its notifications from `GET /api/summary`, which follows the title preview and the muted agents but not the batch size.
- **Saving files:** A file is received in full before the place you picked is opened, so a failed download never changes a file that was already there. If a save fails, only a file created for that save is removed.
- **External links & Back button:** Same-origin navigation stays inside the deck; external PR/Linear links open in your default browser; pressing Back closes any open sheet, comment drawer, or fullscreen viewer first.

To run Android unit & Robolectric UI tests:

```bash
cd android && ./gradlew :app:testDebugUnitTest
```

### Optional Android updates on a private server

Leave updates off for public or shared deployments. Anyone who can load the deck can receive its session cookie. Restrict the HTTPS endpoint to the owner’s devices, keep the backend private, and configure `SWIPEDUCK_PUBLIC_URL` with the external HTTPS origin. Have the trusted proxy set the original Host and HTTPS scheme. The Android app uses the configured server root and the system trust store.

1. Bootstrap a signed, single-APK build manually. Pass `-PswipedeckSelfUpdate=true` and `-PswipedeckUpdateCertSha256=<lowercase SHA-256 hex of the signing certificate>` to Gradle. Use your existing signing process and keep the private key offline. The standard build omits installer access. The self-distribution build fails during Gradle configuration if the certificate pin is missing or invalid.
2. Sign each new monolithic APK with the same key, application ID and a strictly higher version code. Check the APK with `apksigner verify --print-certs`. Confirm the certificate fingerprint matches the pin. Read the version fields from the signed APK.
3. Set `SWIPEDUCK_ANDROID_UPDATE_DIR` to a private directory outside `public/`. Put the complete APK there as `<versionCode>.apk` (for example, `8.apk`). Publish `release.json` by atomic rename after the APK is in place. Never reuse a version code. Use the actual APK byte count and SHA-256 hex digest. The server accepts up to 64 KiB for the JSON file and 128 MiB for the APK. The example below shows the field types with placeholders for the file measurements.

```json
{
  "applicationId": "com.ximanuki.swipedeck",
  "versionCode": 8,
  "versionName": "0.7.0",
  "sizeBytes": 12345678,
  "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "releaseNotes": "Improved offline recovery."
}
```

The server generates the download path. Removing `release.json` withdraws both authenticated endpoints. The app checks metadata after the deck loads and lets you check again in Settings. It asks before downloading and defers installation while input is at risk. Android may ask you to allow this source before showing its update prompt. No silent installation or signing-key rotation is supported.

---

## Environment Variables

Settings can be exported in your shell or saved in `~/.swipeduck/config.env` (`SWIPEDUCK_*` and `SWIPEDECK_*` keys only; shell environment variables always take precedence).

| Variable | Default | Description |
|---|---|---|
| `SWIPEDUCK_HOST` | `127.0.0.1` | Server bind address. Non-loopback binding prints a startup security warning. |
| `SWIPEDUCK_PORT` | `4177` | Server listen port. |
| `SWIPEDUCK_ALLOWED_HOSTS` | *(none)* | Extra comma-separated hostnames added to loopback defaults (`localhost`, `127.0.0.1`, `[::1]`, `::1`). |
| `SWIPEDUCK_PUBLIC_URL` | *(none)* | Optional canonical public `http(s)://host[:port]` origin (e.g. `https://my-mac.tail-example.ts.net:8443`). Strips path/query/hash, rejects credentials (`@`), automatically trusts its host in `allowedHosts`, and auto-resolves the live QR when opened from Mac loopback. |
| `SWIPEDUCK_DATA_DIR` | `~/.swipeduck` | Unified state directory (`0700`) for `config.env`, `inbox.json`, `inbox-token`, `history.json`, `lexicon.md`, and (with Web Push) `web-push-state`. |
| `SWIPEDUCK_CONFIG_ENV` | `<data dir>/config.env` | Override path for `config.env` (absolute, regular non-symlink file, `≤ 64 KiB`, outside credential dirs). |
| `SWIPEDUCK_PROVIDERS` | `auto` | Card sources: `auto` (inbox always, Orca when CLI is installed), `all`, `orca`, or `inbox`. |
| `SWIPEDUCK_QUESTION_GATE` | `on` | Initial position of the question gate switch (`off` to start disabled). After that the value saved from Settings wins. See [ASKING.md §9](ASKING.md#9-問いの自動チェック差し戻し). |
| `SWIPEDUCK_QUESTION_GATE_STORE` | `<data dir>/question-gate.json` | Question gate state (switch, per-question decisions, counters). The block log is `question-gate-events.jsonl` next to it. |
| `SWIPEDUCK_INBOX_STORE` | `<data dir>/inbox.json` | Inbox store (`0600`, atomic temp file + `rename`). |
| `SWIPEDUCK_ACTION_ALLOWED_REPOS` | unset | Comma-separated GitHub repositories allowed for PR checks and merges. |
| `SWIPEDUCK_ACTION_PRESETS_PATH` | `<data dir>/action-presets.json` | Trusted server-side [option actions](#explicit-option-actions). |
| `SWIPEDUCK_METRICS_PATH` | `<data dir>/metrics-events.jsonl` | Zero-secret telemetry JSONL log (`0600`, size-rotated at 1 MiB). |
| `SWIPEDUCK_HISTORY_MEDIA_KEEP` | `3` | How many answered questions per bot keep their media in the answer history (`0`–`100`). Setting `0` without `SWIPEDUCK_HISTORY_MEDIA_KEEP_GLOBAL` disables history media completely. |
| `SWIPEDUCK_HISTORY_MEDIA_KEEP_GLOBAL` | `10` | How many newest answered questions overall keep their media in the answer history (`0`–`100`; kept set is the union of global `keepGlobal` and per-bot `keep`; `0` uses the per-bot rule only). |
| `SWIPEDUCK_INBOX_TOKEN` / `SWIPEDUCK_INBOX_TOKEN_FILE` | `<data dir>/inbox-token` | Bearer token for `/api/inbox/*` and `/mcp`. Env value must be `≥ 32` chars with no whitespace/control chars; file is minted (256-bit, `0600`) on first start. |
| `SWIPEDUCK_WEB_PUSH_SUBJECT` | *(none: Web Push off)* | Optional, experimental. VAPID operator contact (`mailto:` or public `https:` URL, sent to Apple) that enables Web Push (installed iPhone/iPad web apps, desktop and Android browsers). Unset = no notification is ever sent to a push service. See [iPhone Home Screen notifications](#iphone-home-screen-notifications). |
| `SWIPEDUCK_AGENT_NAME` | `Agent` | Default display name for inbox / MCP asks that omit `agent`. |
| `SWIPEDUCK_MCP_MAX_WAIT_SECONDS` | `45` | Optional single-RPC wait cap override for stdio MCP and `/mcp` (clamped `5..120` s; default `45` s stays safely under 60 s / 120 s / 180 s MCP client timeouts). |
| `SWIPEDUCK_LEXICON_PATH` | `~/.agents/owner-lexicon/LEXICON.md` if present, otherwise `<data dir>/lexicon.md` | Override path for the persistent owner glossary Markdown file (absolute, `.md`, non-symlink, outside credential dirs). |
| `SWIPEDUCK_MEDIA_ROOTS` | `~/.orca/bots`, `~/orca`, `~/Library/Application Support/orca`, OS `tmpdir()` | Allowed canonical directories for LIVE media and Bot reply attachment delivery (platform path delimiter). Under `~/.orca`, only `~/.orca/bots/<bot>/{memory,work,scratch,tmp,artifacts,outputs,deliverables}/**` and top-level `~/.orca/bots/<bot>/*.md` are permitted (never dot-segments, `.json`, `bot.json`, `~/.orca/config.json`, tokens, credentials, sessions, or DBs). |
| `SWIPEDUCK_ORCA_BIN` | `orca` on `PATH` | Explicit path to the Orca CLI executable. |
| `SWIPEDUCK_ORCA_FROM` | `swipeduck` | Sender handle passed via `--from` to `orca orchestration send`. Must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`. |
| `SWIPEDUCK_ORCA_BOTS_DIR` | `~/.orca/bots` | Read-only directory scanned for per-bot `bot.json` avatar metadata. |
| `SWIPEDUCK_ORCA_ASSETS_DIR` | `/Applications/Orca.app/.../assets` | Read-only directory scanned for allowlisted bot mascot SVGs. |
| `SWIPEDUCK_LIVE` | `1` | Set to `0` to hard-disable LIVE queue polling, dispatches, SSE, history, and persistent lexicon writes. |
| `SWIPEDUCK_DEMO` | `0` | Set to `1` for offline preview with 8 synthetic demo cards and an in-memory lexicon. |
| `SWIPEDUCK_SENT_TTL_MS` | `900000` (15 min) | Double-display guard TTL in milliseconds for freshly answered Orca asks. |
| `SWIPEDUCK_URL` | `http://127.0.0.1:4177` (MCP) | Target server URL for the stdio MCP bridge (`http:` / `https:` only, no `user:password@`). |

---

## Security Summary

SwipeDuck applies defense in depth across every API and filesystem boundary (see [SECURITY.md](../SECURITY.md) for the full threat model):

- **Loopback default + Host/Origin allowlist:** Blocks DNS rebinding and cross-site requests.
- **Session CSRF token (`X-SwipeDeck-Token`):** 256-bit per-process random token required on all mutating browser routes (including `POST /api/test-card`).
- **Separate Bearer token for `/api/inbox/*` and `/mcp`:** Constant-time compare, `≥ 32` chars / no-whitespace enforcement on `SWIPEDUCK_INBOX_TOKEN`, `0600` token file, never exposed in HTML, `/api/health`, API responses, or logs. `/mcp` additionally refuses any cross-origin browser `Origin` (`Origin` must equal `Host`).
- **Resilient atomic state & config boundaries:** `inbox.json` and `history.json` write atomically (`0600`), roll back memory on persist failure (`inbox.ts`), and switch to read-only fallback instead of overwriting unreadable files when backup rename fails. `config.env` accepts only regular non-symlink files (`≤ 64 KiB`) and `SWIPEDUCK_*` and `SWIPEDECK_*` keys.
- **SSE cap & clean teardown:** `GET /api/events` enforces same-origin guards and a 32-client cap (`429`), cleaning up timers and Orca fingerprint polling on disconnect.
- **One Orca read per poll:** each 10 s poll reads every bot's needs-you and in-progress items in one `orca` call per bot. For 5 s from its start (`FLEET_REUSE_MS`) that read also answers `GET /api/queue?reuse=1`, the refetch a page makes after a `queue_changed` event with `reason: "poll"`, and for 2 s after such an event `GET /api/summary`. `/api/queue` without `reuse=1` (a refresh by hand) always asks Orca, and so does everything after an answer: a read that began before the answer is never used after it. A read that begins after the answer can still be out of date: its list may name an item the bot takes up a moment later. So every read opens each listed item, and one whose status is no longer needs-you is neither a card nor counted (`bots[].needsYou`, `pendingCount`); a status Orca does not report leaves the card as it is. An answered card comes back before `SWIPEDUCK_SENT_TTL_MS` only with another ask id, or after its item was seen to leave needs-you; a card without an ask id (the item could not be opened, for one) is not taken for a new question.
- **Smaller answers:** the build's text files and the lists the page asks for again and again (`/api/queue`, `/api/agent/thread`, `/api/history`, …; the exact set is `GZIP_JSON_PATHS`) are sent with gzip to clients that ask for it, and a build file that did not change is answered with `304`. The page itself is never a `304`: it carries the session token. Attachments, media, ranges and the live stream are always sent as they are.
- **Shell-free CLI execution & media sandbox:** `Bun.spawn([orcaBin, ...args])` with `0600` `--body-file`; opaque 128-bit media IDs (`/api/media/<32-hex>`) with `realpathSync` + `lstatSync` checks, credential directory denylist, `.env*` refusal, and SVG `sandbox` CSP.
- **Strict DOM rendering & Service Worker isolation:** Cards, glossary terms, and code/diff blocks are constructed via `textContent` (zero `innerHTML` for untrusted content); Service Worker never caches `/api/*`.

---

## Repository Structure

```text
android/   standalone Android WebView + Compose wrapper (Smoked Slate setup/offline UI, Kid Duckie 01 adaptive icon,
           origin-checked native voice/theme bridge, build-apk.sh, unit & Robolectric UI tests)
assets/    Product screenshots, diagrams and light/dark brand marks
docs/      THEMES.md — keyboard, appearance, sound, motion and local storage
           ASKING.md — how agents should write asks (3 layers, structured options, code blocks, lexicon)
           INTEGRATIONS.md — stdio MCP, Streamable HTTP /mcp, HTTP Inbox, CLI & doctor setup per agent
public/    generated index.html, styles.css, sw.js, manifest, icons, skin-init.js, brand/, sfx/, foley/, demo media
scripts/   demo.ts — isolated sample cards
           brand.ts — generate README artwork
           build.ts — CSS concat, PWA icons, content-hash ASSET_VERSION, client bundle & template rendering
src/
  cli.ts   zero-dependency CLI (start / mcp / doctor / token / qr / service / hook)
  cli/     macOS LaunchAgent service manager (service.ts) & fail-safe execution-approval hook bridge (hook.ts)
  client/  modular UI orchestrator, state/sync, SSE client, i18n (JA/EN), speech, media-card, gestures,
           undo queue, fullscreen viewer, voice drawer, styles/, sheets/ (settings/history/clarify/lexicon/hold/original)
  mcp/     zero-dependency MCP protocol handler (8 tools + swipeduck://lexicon) & stdio bridge
  server/  HTTP server, security, summary (/api/summary), providers/ (QueueProvider registry, Orca, Inbox, Sandbox),
           mcp-http (/mcp), events (SSE), history, config-env, ask/card-core, lexicon, bot-avatars, agent-icons
  shared/  types, qr (zero-dep ISO QR v1–10 M encoder), answers, clarify, links, bot-name, themes, color-engine (OKLCH / WCAG)
tests/
  unit/      bun test suites (providers, inbox resilience, MCP HTTP/stdio, CLI, i18n, build, security)
  e2e/       mobile, multi-theme, and v2 live-feature headless Chrome suites
  fixtures/  fake-orca.ts — the only Orca CLI the tests ever call
```

## Third-Party Trademarks

Product names, brand marks, and product-native logos bundled as local static SVGs in `src/server/agent-icons.ts` (26 brand marks covering 27 supported products) are trademarks or registered trademarks of their respective owners (Google LLC for Google Antigravity and Google Gemini CLI; Anthropic, PBC for Claude Code and Claude Desktop; OpenAI, Inc. for OpenAI Codex, OpenAI, ChatGPT, and OpenAI Dots; Anysphere / xAI / SpaceX for Cursor / Grok Build, Grok Bot, and Grok; Meta Platforms, Inc. for Meta Muse; Hark Pro (`hark.com`) for Hark and Hark Pro; Cognition AI, Inc. for Devin; OpenClaw; Nous Research, Inc. for Hermes; Orca; Ping Labs for T3 Code; Melty Labs / Conductor for Conductor; Anomaly for OpenCode; GitHub, Inc. for GitHub Copilot; Zed Industries, Inc. for Zed; Sourcegraph, Inc. for Amp; Factory AI, Inc. for Factory / Droid; Amazon Web Services, Inc. for Kiro; Block, Inc. for Goose; Exafunction / Windsurf for Windsurf; and Cline Bot Inc. for Cline). They are used solely to identify connected AI agents inside SwipeDuck and do not imply endorsement or affiliation. See [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for the full scope and asset licensing carve-out.
