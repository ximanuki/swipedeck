<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-banner-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/hero-banner-light.png">
    <img src="assets/hero-banner-light.png" alt="SWIPEDECK — Mobile-First Decision Deck PWA Built for Orca Bot Queues: the Smoked deck with a link pill and a 6-item media card in Sage, using synthetic demo bots" width="100%">
  </picture>
</p>

<p align="center">
  <a href="#orca-integration-and-https-for-mobile-pwa"><img src="https://img.shields.io/badge/ORCA_BOT-NATIVE-D93626?style=flat-square&labelColor=1C1C1C" alt="Orca Bot Native"></a>
  <a href="#connect-any-ai-agent-mcp--http-inbox"><img src="https://img.shields.io/badge/ANY_AI_AGENT-MCP_%2B_HTTP_INBOX-2E2E2E?style=flat-square&labelColor=1C1C1C" alt="Any AI Agent via MCP and HTTP Inbox"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/RUNTIME-ZERO_DEPS_(BUN_%2B_TS)-2E2E2E?style=flat-square&labelColor=1C1C1C" alt="Zero Runtime Dependencies (Bun + Strict TypeScript)"></a>
  <a href="#5-color-schemes-and-live-customizer"><img src="https://img.shields.io/badge/THEMES-5_SCHEMES_%2B_CUSTOM-2E2E2E?style=flat-square&labelColor=1C1C1C" alt="5 Color Schemes + Custom"></a>
  <a href="#card-anatomy-and-safety-architecture"><img src="https://img.shields.io/badge/SAFETY-0.65s_HOLD_%2B_8s_UNDO-2E2E2E?style=flat-square&labelColor=1C1C1C" alt="0.65s Hold-to-Confirm and 8s Undo Queue"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/LICENSE-MIT-2E2E2E?style=flat-square&labelColor=1C1C1C" alt="MIT License"></a>
</p>

<p align="center">
  <b>Orca Bot の判断待ち（<code>needs-you</code>）も、MCP・HTTP でつないだどの AI エージェントの問いも、スマートフォンの親指 1 本で安全に捌くモバイル PWA です。</b><br>
  <sub><b>Orca Bot Native + Any AI Agent via MCP &amp; HTTP Inbox.</b> Mobile-first decision deck PWA — 3-layer cards, 0.65s hold-to-confirm, 8s undo queue, and a unified Smoked Slate deck with 5 curated color schemes (Smoke / Sage / Cobalt / Sand / Plum × Light/Dark) plus a full-freedom 4-color Customizer.</sub>
</p>

### 導入すると何が変わるか

- **長い報告を「決めること・影響・原文」の 3 層へ即整理**: 結論・前提・選択肢別の帰結を前面に出しつつ、タップ可能な `https://…` リンクピル、現在ターンの最新相談文を正確に出す **原文** シート、連続質問（`問い 1 / N`）を一貫表示。
- **誤スワイプと誤送信を防ぐ 2 段の安全機構**: 不可逆な選択肢（`戻せない`＋理由付き）は `0.65s` 長押しで確定し、送信確定後も `8` 秒間のカウントダウン・キュー（`取り消す` / `今すぐ送る`）でキャンセル可能。
- **Smoked Slate 統一デッキ × 5 カラースキーム＋ライブ Customizer & PWA 手触り**: 1 つの Smoked Slate シェルに `Smoke / Sage / Cobalt / Sand / Plum` × 明暗の 5 スキームと、明暗それぞれ 4 色（背景・カード・文字・アクセント）をカラーコードどおりに塗れる `Custom` を用意。プリセットの文字コントラストは WCAG 2.1 AA/AAA を満たし、`Custom` でも任意の自動補正（Auto-Guard）で読みやすさを守れる。Signal Red は画面の `≤ 0.50%` に限定。いずれもリロードなしで即時切替。右上の再取得アイコンからホーム画面 PWA でもワンタップ更新。
- **Orca ネイティブ ＋ どの AI エージェントからも**: Orca の Bot はこれまでどおり CLI 連携で動き、Claude Code・Codex・Cursor などのエージェントや CI・Webhook も、MCP サーバー（`bun run mcp`、ツール `ask_owner` / `get_answer` / `cancel_ask`）か HTTP Inbox（`POST /api/inbox/asks`、Bearer トークン）で同じデッキに判断カードを積み、スワイプの答えを構造化 JSON で受け取れる。
- **ローカル完結の多層防御＆「分からん」辞書ループ**: Loopback 既定・256-bit CSRF・シェルレス CLI 実行・`nextCursor` 完全ページ送り・現在ターン限定メディア・`分からん` 差戻しと `LEXICON.md` 育成・送信文面の確認待ち解除ルールまで標準搭載。

SWIPEDECK is **Orca Bot native** and open to **any AI agent**. It boots straight into **LIVE**: when the `orca` CLI is installed it reads your local Orca Bot `needs-you` queue and sends your answers back to the bots, and on every machine — with or without Orca — a token-protected **HTTP Inbox** and a stdio **MCP server** let any other agent put decision cards on the same deck and get your swipe back as structured JSON (see [Connect Any AI Agent](#connect-any-ai-agent-mcp--http-inbox)). Zero runtime dependencies (`"dependencies": {}`), built on Bun and strict TypeScript. To look around without Orca, start the optional offline preview with `SWIPEDECK_DEMO=1` — it serves a built-in synthetic sample deck, never calls Orca, and never sends anything.

---

## 5 Color Schemes and Live Customizer

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/skins-showcase-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/skins-showcase-light.png">
    <img src="assets/skins-showcase-light.png" alt="The unified Smoked Slate shell in 5 curated color schemes (Smoke, Sage, Cobalt, Sand, Plum), each with a light and dark swatch pair, next to the settings sheet with the 4-color Custom editor (canvas, card, text, accent)" width="100%">
  </picture>
  <br>
  <sub><b>FIG. 01</b> — One Smoked Slate shell in 5 curated color schemes (<code>Smoke</code>, <code>Sage</code>, <code>Cobalt</code>, <code>Sand</code>, <code>Plum</code> × Light / Dark) plus the 4-color Customizer (<code>Custom</code>), captured from the <code>SWIPEDECK_DEMO=1</code> preview. WCAG 2.1 AA/AAA text contrast on every preset · Signal Red <code>≤ 0.50%</code> of the screen.</sub>
</p>

Every scheme shares the same Smoked Slate layout (stacked-deck depth, in-card confirm pill, floating bottom capsule); only the palette changes.

| Scheme | Canvas (Light / Dark) | Primary CTA (Light / Dark) | Character |
|---|---|---|---|
| `01` Smoke | `#D6D6D6` / `#252525` | `#1B1B1B` / `#F2F2F2` | Neutral monochrome, `OKLCH C ≤ 0.002`. |
| `02` Sage | `#D0DBD5` / `#1A2320` | `#144B3C` / `#78D0B2` | Celadon mist & deep kiln green. |
| `03` Cobalt | `#CFD7E3` / `#1A202B` | `#1A427A` / `#89B8FA` | Misty slate & Prussian cobalt. |
| `04` Sand | `#DCD6CB` / `#221F1B` | `#573B1A` / `#E5BC7E` | Archival limestone & burnished bronze. |
| `05` Plum | `#D7D2E0` / `#201C28` | `#4A306D` / `#C4ACED` | Twilight sumi-violet. |

### `+ Custom` — Full-Freedom 4-Color Customizer

Pick **Custom** in the Settings Sheet to paint the deck with exactly the colors you choose. Light and Dark are edited and saved **independently**, each from four core colors — **canvas**, **card**, **text**, and **accent** (the primary CTA) — entered with a color picker or as a hex code that is rendered **verbatim** (pure `#000000` OLED black or a saturated accent stays exactly as typed). Every change previews instantly on the live deck, and a contrast badge shows the text-on-card ratio (`AAA` / `AA` / `低め`).

- **Opt-in WCAG Auto-Guard:** off by default. Turn it on and the engine walks text, secondary ink, and the CTA along their OKLCH hue until they meet WCAG 2.1 (text ≥ 7:1 on the card, secondary text ≥ 4.5:1, CTA label ≥ 4.5:1 and CTA ≥ 3:1 against the card); your own colors stay untouched while it is off.
- **Detail overrides:** an expandable **詳細** section lets you pin `border`, `optionBg` (option surface), `optionSelectedBg` (selected option), and `dockBg` (bottom dock); clear any of them to fall back to the derived value.
- **Copy from preset:** start from any of the 5 schemes for the current Light / Dark mode, then fine-tune.
- **1-tap reset:** **初期値に戻す** restores the current mode's Custom colors.
- **No flash on reload:** the palette persists and is painted before first render by `public/skin-init.js`. The same colors can be shared as strict URL parameters (`?scheme=custom&mode=dark&canvas=000000&card=121216&text=F5F5F7&accent=FF8A00&guard=0`); malformed values are ignored.

Color scheme, light/dark tone, text density, sound/haptics, and the owner lexicon all live in the real-time **Settings Sheet** and switch instantly without a reload. The app mark is the monochrome **C1 Stacked Aperture**.

---

## Card Anatomy and Safety Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-anatomy-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/architecture-anatomy-light.png">
    <img src="assets/architecture-anatomy-light.png" alt="Diagram of the 3-layer card, the 0.65s hold guard, the 8s undo queue, the local security layers, the clarify and lexicon loop, and the multimedia viewer" width="100%">
  </picture>
  <br>
  <sub><b>FIG. 02</b> — Raw ask → 3-layer card → 0.65s hold guard → 8s undo → loopback + CSRF + shell-free CLI, with the clarify / lexicon loop and the multimedia viewer.</sub>
</p>

### Highlights

- **3-Layer Decision Cards + Multi-Step Sequences**
  - **Layer 1 (Always visible):** What needs deciding (`決めること`), what is blocked (`止まっている`), reassurance (`安心材料`), and inline glossary terms (`用語`).
  - **Layer 2 (Always visible):** Structured option rows (`01`–`04`) showing what happens, what the bot does, what you do by hand, and whether the choice is reversible (`戻せる` / `戻せない` + reason).
  - **Layer 3 (On demand):** Full original bot report, complete option details, and external links via the **原文** sheet.
  - **Active-ask 原文:** the sheet shows the words of the ask you are answering — the ask's `context`, else the ask event's own text, else the newest bot text of the current turn — and falls back to the item description only when nothing newer exists, so a stale description written when the item was opened never hides the current question.
  - **Multi-step sequences (`2`–`N` questions):** Step through dependent questions (`問い 1 / N` → `N / N`) and submit all answers in a single structured response.
- **Four-Edge Swipe Model**
  - **Options 1–4 on `→ ← ↑ ↓`:** the recommended option (or the first one) sits on the right (`→`), and the rest follow on left, up, and down (`←` `↑` `↓`). A down swipe is a real 4th choice, sent as `via: "swipe-down"`; an irreversible 4th option still needs the 0.65 s hold.
  - **5th+ options as tap rows:** any option beyond the fourth appears as a row marked with a neutral `·`; tap it, then confirm.
  - **Safe walls:** an edge without an option is a rubber-band wall. On a card with `<=3` options, down is a wall too: the card springs back within 28 px with a soft thud, and nothing is queued or sent.
  - **Skip without deciding:** `< 1 / N >` is the only way to move on without answering. The card stays in the queue and nothing is sent; there is no defer tray.
- **Tappable Links**
  - `https://…` URLs and Markdown links (`[label](https://…)`) in the bot's text become real links that open in a **new tab** (`target="_blank" rel="noopener noreferrer"`). Every URL of the current ask plus the item's links also appears as a one-tap pill strip right below Layer 1.
  - Only `http:` / `https:` become links, and URLs carrying userinfo (`https://trusted.example@evil.example`) are rejected. Tapping or dragging on a link never swipes the card, and Enter / Space on a focused link or button runs that control instead of opening the media viewer.
- **Safety-First Confirmation & 8-Second Undo Queue**
  - **Hold-to-confirm protection (0.65 s):** Any option marked irreversible (`戻せない` with a stated reason) activates hold-to-confirm protection with full center-text hit-target support across mouse, touch, and keyboard.
  - **8-second Undo window:** Decisions and comments enter a live countdown toast (`あと 8 秒`) where **取り消す** cancels before any `POST` or CLI dispatch occurs, or **今すぐ送る** dispatches immediately.
- **Complete Orca Reads & Step-1 Clear Directive**
  - **`nextCursor` pagination:** both the `needs-you` item list (`--cursor`) and each item's event history (`--after`) are followed to the last page, with a guard against cyclic cursors, so no item and no recent event is dropped.
  - **Step 1 for the receiving bot:** every answer, comment, and clarify message carries a `【受信 Bot への最優先手順】` block. Answers and clarify requests place it right before their machine-readable `swipedeck: {...}` last line; free-text comments have no `swipedeck:` line and end with the block itself. It tells the bot to check the item's Version and move it to `in-progress` first, so the same ask is not shown to you again. See [docs/ASKING.md](docs/ASKING.md) §5.1 and §6.3.
  - **Direct LIVE boot:** no in-app mode switch and no sample-card fallback; `SWIPEDECK_DEMO=1` gives an offline preview instead.
- **Lower Thumb-Zone Controls**
  - **分からん (Clarify):** Send structured feedback (`言葉が分からない` / `結果が分からない` / `背景が見えない` / `実物を見たい`) back to the agent and grow your personal glossary (`LEXICON.md`).
  - **コメント (Unified Comment & Memo Drawer):** Attach a short note (`メモとして添える`) that rides on your next decision, or reply directly with quick chips, text, or **Web Speech API (`ja-JP`)** voice input.
  - **`‹ 1 / N ›` Card Switcher:** Non-destructive card navigation scoped to `ALL` or any active bot filter while preserving drafted notes and selected options per card.
  - **Header refresh:** the top-right icon re-fetches the queue — handy in a Home Screen PWA without pull-to-refresh. Each bot on the rail shows one of three states: an amber dot while it has cards waiting for you, a subtle monochrome orbiting arc while it works in the background, and nothing at all when idle.
- **Bot & Side-Chat Scaling**
  - **Side-chat card pill:** an item that came from a non-home Orca chat shows a compact pill with the chat's title in the card header (single line, ellipsized, control characters stripped), so you know which conversation you are answering. Home-chat items carry no pill.
  - **Unicode / international bot names:** one shared rule (`BOT_NAME_RE` in `src/shared/bot-name.ts`) accepts Unicode letters and digits (for example `経理くん`) plus space `_ . -` for the CLI arguments, dispatch, and the avatar route, while names that start with `-`, contain quotes, `/`, `..`, control characters, or shell metacharacters are always rejected.
  - **Bounded parallel queue fetching:** bot lists and item details are fetched concurrently with at most `6` `orca` CLI calls in flight, and cards and errors are still returned in a deterministic bot order.
- **Mobile Touch Polish**
  - **Ghost-click scrim guard:** every bottom sheet closes through `bindBackdropDismiss` (`src/client/backdrop.ts`): a scrim click only closes the sheet when the press also started on the scrim, and clicks in the first `250 ms` after opening are ignored, so the delayed synthetic click from the opening tap never shuts the sheet again.
  - **Forgiving tap targets:** small card controls such as the **原文** pill keep a compact 28px look with a ~46px invisible hit slop, and a tap whose thumb rolls a few pixels or is held slightly long is still recognized as a tap instead of snapping back.
  - **Smooth Original Context scrolling:** the **原文** sheet has a grip and a flex body that is the only scroll region, so long bot reports scroll with a normal touch drag.
- **Offline Tactile Sound Bank**
  - **8 mastered cues, ~43 KB total:** `tick`, `slam`, `reject`, `thud`, `undo`, `clear`, `hold-loop`, and `sheet` ship as small mono MP3s in `public/sfx/` (`43,255 B` for all eight, no ID3 tags) and give swipes, stamps, undo, deck-clear, sheet opening, and the hold-to-confirm charge a physical feel.
  - **Precached by the Service Worker:** every `/sfx/<cue>.mp3?v=19` is part of the versioned precache, so after the first visit the sounds play offline with zero latency. The cues are fetched and decoded lazily on the first tap or key press (an `AudioContext` needs a user gesture anyway), never before.
  - **Automatic WebAudio synth fallback:** if a cue is not decoded yet, cannot be fetched (offline before the first cache fill), or the browser cannot decode it, the built-in Web Audio synth plays an equivalent tone instead, and a later gesture retries the missing cues.
  - **Zero CDN requests:** all audio is served from the app's own origin; turning sound off in settings stops playback, including a running hold charge.
- **Unlimited Multimedia Viewer**
  - Horizontally scrollable media strip on cards supporting photos, SVGs, videos (`Range` streaming), and inline audio playback with no arbitrary attachment limit.
  - **Current-turn media only:** a card shows the attachments of the ask you are answering — the ask event's own media, or else the most recent attachment posted since the last cycle boundary (your reply, an earlier ask or answer, or the item leaving `needs-you`). Deliverables from earlier rounds stay in the bot's history instead of piling up on the card.
  - Fullscreen viewer with **horizontal flick** to switch media (never accidentally commits the underlying card), **downward flick** to close, **double-tap / pinch-to-zoom (`1.0×`–`3.5×`)**, portrait/landscape rotation toggle for images, and custom video/audio transport controls.

---

## Quick Start

Requires [Bun](https://bun.sh/) (`>= 1.2`).

```bash
git clone https://github.com/ximanuki/swipedeck.git
cd swipedeck
bun install
bun run start                    # LIVE: Orca queue (when the `orca` CLI is installed) + agent inbox
bun run mcp                      # optional: stdio MCP server for AI agents (talks to the running server)
SWIPEDECK_DEMO=1 bun run start   # optional offline preview: sample deck, nothing is sent
```

Open `http://127.0.0.1:4177/`. There is no in-app mode switch: the page always starts in LIVE and loads the queue right away. If the queue cannot be fetched, an error banner says why (tap it, or focus it and press Enter / Space / Esc, to dismiss) — the app never falls back to sample cards.

With `SWIPEDECK_DEMO=1` the server answers every route from 7 synthetic demo cards (`ReleaseBot`, `DesignBot`, `OpsBot`, `EditorialBot`, `BuildBot`) covering irreversible hold-to-confirm, 6-item mixed multimedia (UI specimen PNG, comparison SVGs, MP4 video, WAV audio), 2-step and 4-step sequences, and clarify/lexicon workflows, plus an in-memory lexicon. The UI looks exactly like LIVE, but the Orca CLI is never called and no file is written. Without `SWIPEDECK_DEMO=1`, a request that explicitly asks for `mode: "sandbox"` is refused (`400 demo_disabled`), so sample cards can never mix into a real queue.

### Development & Test Commands

```bash
bun run dev        # Build client bundle + watch server
bun run build      # Bundle src/client/main.ts -> public/dist/app.js, src/client/skin-init.ts -> public/skin-init.js & generate PWA PNG icons
bun run typecheck  # Strict TypeScript check (tsc --noEmit)
bun test           # Run unit test suite (tests/unit/*.test.ts)
bun run test:e2e   # Run mobile + multi-theme headless Chrome/Chromium E2E suites (ephemeral port)
bun run mcp        # Start the stdio MCP server (ask_owner / get_answer / cancel_ask)
```

> E2E tests launch your locally installed Chrome/Chromium via `playwright-core` (set `SWIPEDECK_CHROME` to override the binary path) against ephemeral `127.0.0.1:0` servers. Live dispatch tests run exclusively against `tests/fixtures/fake-orca.ts`. Unit tests preload `tests/setup.ts` (via `bunfig.toml`) so they never read or write your `~/.swipedeck` inbox store or token.

---

## Orca Integration and HTTPS for Mobile PWA

To triage live Orca bot queues (requires the local `orca` CLI):

1. Ensure the `orca` CLI is on your `PATH` (or set `SWIPEDECK_ORCA_BIN`).
2. Keep SWIPEDECK bound to loopback (`127.0.0.1:4177`) and expose it to your phone over **HTTPS** via a private tunnel such as Tailscale Serve or an authenticated HTTPS reverse proxy:

   ```bash
   # Example: expose local SWIPEDECK over private Tailscale HTTPS
   tailscale serve --https=8443 http://127.0.0.1:4177

   # Allowlist your private hostname so Host / Origin checks pass
   SWIPEDECK_ALLOWED_HOSTS="my-host.tailnet.ts.net" bun run start
   ```

3. Open `https://my-host.tailnet.ts.net:8443` on your phone and install it as a PWA ("Add to Home Screen"). It opens directly on your LIVE queue; every decision still goes through the 8-second Undo window (and hold-to-confirm for irreversible options) before anything reaches a bot.

> **Why HTTPS matters on mobile:** Mobile browsers require a secure context (`https://` or `localhost`) for **PWA installation** (Service Worker registration) and **Web Speech API (`ja-JP`)** microphone dictation. Never bind SWIPEDECK directly to `0.0.0.0` on an untrusted LAN — always terminate TLS behind Tailscale or an authenticated reverse proxy.

For writing agent questions that render cleanly in SWIPEDECK's 3-layer format, and for what a bot must do when an answer arrives, see [docs/ASKING.md](docs/ASKING.md).

---

## Connect Any AI Agent (MCP & HTTP Inbox)

Orca stays first-class, but it is no longer required. With the default `SWIPEDECK_PROVIDERS=auto`, `bun run start` always serves the **HTTP Inbox** and adds the Orca queue only when the `orca` CLI is installed. Inbox cards use the same card grammar as Orca asks — 3 layers, four-edge swipes, 0.65 s hold for irreversible options, 8 s undo, 分からん, and the owner lexicon.

On first start SWIPEDECK mints `~/.swipedeck/inbox-token` (256-bit, `0600`). The inbox uses this **Bearer token**, separate from the browser CSRF token: neither one opens the other's routes.

**MCP (stdio).** Add one line to your agent's MCP config to get three tools: `ask_owner` (puts a card on the deck and returns your answer the moment you swipe; waits 300 s by default, up to 3600 s), `get_answer`, and `cancel_ask`. The MCP server reads the same user's token file itself, so no token goes into the config.

```bash
claude mcp add swipedeck -e SWIPEDECK_AGENT_NAME="Claude Code" -- bun /path/to/swipedeck/src/mcp/index.ts   # Claude Code
codex mcp add swipedeck --env SWIPEDECK_AGENT_NAME=Codex -- bun /path/to/swipedeck/src/mcp/index.ts          # Codex CLI
```

Config examples for Antigravity, Cursor, T3 Code, OpenCode, OpenClaw, Hermes and more — plus how to test the MCP server on its own — are in [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

**HTTP Inbox.** Environments without MCP (CI, webhooks, shell scripts) call the inbox directly:

```bash
TOKEN="$(cat ~/.swipedeck/inbox-token)"; [ -n "$TOKEN" ] && echo "token set"
curl -sS -X POST http://127.0.0.1:4177/api/inbox/asks \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agent":"BuildBot","title":"Release go/no-go","decide":"Ship v1.4 today?","question":"Ship it?","options":[{"label":"Ship"},{"label":"Wait until tomorrow"}]}'
# -> 201 {"ok":true,"id":"<askId>","cardId":"inbox:<askId>","itemNumber":1,...}
curl -sS "http://127.0.0.1:4177/api/inbox/asks/<askId>/wait?timeoutMs=60000" -H "Authorization: Bearer $TOKEN"
```

| Endpoint | Returns |
|---|---|
| `POST /api/inbox/asks` | `201 { ok, id, cardId, itemNumber, ask, warnings }` |
| `GET /api/inbox/asks?status=pending\|all` | `{ ok, asks }` (default `pending`) |
| `GET /api/inbox/asks/:id` | `{ ok, ask }` / `404` |
| `GET /api/inbox/asks/:id/wait?timeoutMs=` | `{ ok, status, ask }` as soon as it resolves; default 60 s, capped at 120 s per call (`status: "pending"` on timeout) |
| `DELETE /api/inbox/asks/:id` | Withdraws an unanswered card (`status: "cancelled"`) / `404` |

The answer (`ask.resolution`) carries `status` (`answered` / `clarify` / `comment` / `cancelled`), a readable `summary`, structured `answers` (`q`, `prompt`, `option`, `label`, `kind`) or `clarify` / `comment`, plus `note`, `held`, `via`, and `answeredAt`. It never includes Orca CLI steps. How to write good asks: [docs/ASKING.md](docs/ASKING.md) §8. Auth model: [SECURITY.md](SECURITY.md).

| Inbox limit | Why |
|---|---|
| 200 pending inbox cards (`429` beyond) | Hundreds of cards on a human deck means a runaway loop; stop it so real asks are not buried. |
| 500 resolved inbox records | The store is rewritten on every change, so the oldest resolved records are dropped (pending ones never are). |
| 120 s per wait call (default 60 s) | Shorter than common proxy / HTTP client idle timeouts; the MCP server keeps re-waiting in 120 s steps. |
| `ask_owner` waits 300 s by default, 3600 s max | One tool call never blocks forever; continue with `get_answer` (up to 300 s per call). |
| Title 200 chars · 8 questions · 12 terms (40-char word, 200-char note) | Same caps as Orca asks (`ask.ts`). |

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `SWIPEDECK_HOST` | `127.0.0.1` | Server bind address. Binding to a non-loopback host prints a startup security warning. |
| `SWIPEDECK_PORT` | `4177` | Server listen port. |
| `SWIPEDECK_ALLOWED_HOSTS` | *(none)* | Extra comma-separated hostnames added to loopback defaults (`localhost`, `127.0.0.1`, `[::1]`, `::1`). |
| `SWIPEDECK_MEDIA_ROOTS` | `~/.orca`, `~/orca`, `~/Library/Application Support/orca`, OS `tmpdir()` | Allowed canonical directories for LIVE media delivery, separated by the platform path delimiter (`:` on macOS/Linux, `;` on Windows). |
| `SWIPEDECK_ORCA_BIN` | `orca` on `PATH` | Explicit path to the Orca CLI executable. |
| `SWIPEDECK_ORCA_FROM` | `swipedeck` | Sender handle passed via `--from` to `orca orchestration send` (needed when the server runs outside an Orca terminal). Must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`; an invalid value stops startup. |
| `SWIPEDECK_LIVE` | `1` | Set to `0` to hard-disable `LIVE` queue polling, dispatches (Orca and inbox), and persistent lexicon writes. |
| `SWIPEDECK_PROVIDERS` | `auto` | Card sources: `auto` (inbox always, Orca only when its CLI is installed), `all`, `orca`, or `inbox`. |
| `SWIPEDECK_DATA_DIR` | `~/.swipedeck` | SWIPEDECK state directory (created `0700`). |
| `SWIPEDECK_INBOX_STORE` | `<data dir>/inbox.json` | Inbox store (`0600`, atomic temp file + `rename`). |
| `SWIPEDECK_INBOX_TOKEN` / `SWIPEDECK_INBOX_TOKEN_FILE` | `<data dir>/inbox-token` | Bearer token for `/api/inbox/*`. The file is minted (256-bit) on first start; the token is never logged or served. |
| `SWIPEDECK_AGENT_NAME` | `Agent` | Display name for inbox asks that omit `agent` (also read by the MCP server). |
| `SWIPEDECK_DEMO` | `0` | Set to `1` for the optional offline preview: the built-in sample deck and an in-memory lexicon answer every route (responses still say `mode: "live"`), the Orca CLI is never called, and nothing is sent or written. |
| `SWIPEDECK_LEXICON_PATH` | `~/.agents/owner-lexicon/LEXICON.md` | Override path for the persistent owner glossary Markdown file (must be absolute, `.md`, non-symlink, outside credential dirs). |
| `SWIPEDECK_ORCA_BOTS_DIR` | `~/.orca/bots` | Read-only directory scanned for per-bot `bot.json` avatar metadata. |
| `SWIPEDECK_ORCA_ASSETS_DIR` | `/Applications/Orca.app/.../assets` | Read-only directory scanned for allowlisted bot mascot SVGs (falls back to generated initial tiles when absent). |
| `SWIPEDECK_SENT_TTL_MS` | `900000` (15 min) | Double-display guard TTL in milliseconds: hides a freshly answered LIVE ask until the bot moves the item out of `needs-you`, posts a new ask, or the TTL expires. |
| `SWIPEDECK_CHROME` | *(auto-detected)* | Explicit Chrome/Chromium executable path for `bun run test:e2e` (macOS, Linux, and Windows standard paths are auto-detected). |
| `SWIPEDECK_URL` | `http://127.0.0.1:4177` (MCP) / *(ephemeral `127.0.0.1:0`)* (E2E) | Server URL the MCP server talks to (`http:` / `https:` only, no `user:password@`). Also the optional target base URL for `tests/e2e/themes-v2.e2e.ts` (when unset, E2E launches an isolated ephemeral local server). |
| `SWIPEDECK_ELEMENTS_ADAPTER` | *(built-in capture)* | Optional external Playwright element-bounds capture adapter module for `tests/e2e/mobile.e2e.ts`. |

---

## Security Summary

SWIPEDECK applies defense in depth across every API and filesystem boundary (see [SECURITY.md](SECURITY.md) for the full threat model):

- **Loopback default + Host/Origin allowlist:** Blocks DNS rebinding and cross-site requests.
- **Session CSRF token (`X-SwipeDeck-Token`):** 256-bit per-process random token required on all mutating HTTP methods.
- **Separate inbox Bearer token:** `/api/inbox/*` requires `Authorization: Bearer <inbox token>` on every method (constant-time compare, `0600` token file); it never appears in `index.html`, `/api/health`, API responses, or logs, and it cannot call the browser decision APIs.
- **Shell-free CLI execution:** `Bun.spawn([orcaBin, ...args])` with `0600` temporary `--body-file` cleaned up in `finally`; server-side card validation and `confirmLive` / `confirmIrreversible` enforcement.
- **Opaque media IDs + canonical path checks:** 128-bit random IDs (`/api/media/<32-hex>`), `realpathSync` + `lstatSync` symlink re-validation, credential directory denylist (`~/.ssh`, `~/.aws`, `~/.claude`, `~/.codex`, `~/.gemini`, `~/.config`, `~/.gnupg`, `~/.kube`, `~/.docker`), `.env*` refusal, HTTP `Range`, and SVG `sandbox` CSP.
- **Link sanitizing:** only `http:` / `https:` URLs without userinfo become links, on the server (`card.links`) and in the client.
- **Strict client rendering & Service Worker isolation:** DOM constructed via `textContent` (zero `innerHTML` for bot content); Service Worker never caches `/api/*`.

---

## 日本語クイックスタート

SWIPEDECK は **Orca Bot ネイティブ**で、MCP と HTTP Inbox を通じて **どの AI エージェントからも**使えます。起動するとそのまま **LIVE** で開き、`orca` CLI があれば手元の Orca Bot の判断待ち（`needs-you`）を読み込んで答えを Bot へ返します。Orca が無くても、Bearer トークンで守られた HTTP Inbox（`POST /api/inbox/asks`）と MCP サーバー（`bun run mcp`）から、ほかのエージェントが同じデッキに問いを積めます。Orca が無い環境では、`SWIPEDECK_DEMO=1` で合成のデモカードを表示できます（Orca を呼ばず、何も送信しません）。画面の中に SANDBOX / LIVE の切り替えはありません。

```bash
git clone https://github.com/ximanuki/swipedeck.git
cd swipedeck
bun install
bun run start                    # LIVE（Orca は CLI があるとき＋エージェント用 Inbox）
bun run mcp                      # 任意: AI エージェント向けの MCP サーバー（stdio）
SWIPEDECK_DEMO=1 bun run start   # 任意: Orca なしのデモ表示（何も送信しない）
```

ブラウザで `http://127.0.0.1:4177/` を開きます。取得に失敗したときはエラーのお知らせを出し、デモのカードに切り替えることはしません。`SWIPEDECK_DEMO=1` で起動した場合だけ、7 枚のデモカード（3 層構造カード、不可逆操作の長押し保護、写真・SVG・動画・音声を含む 6 点マルチメディア、2 問・4 問連続質問、`分からん`＋用語辞書）を LIVE と同じ見た目で操作できます。このとき Orca CLI は呼ばず、ファイルにも書きません。

- **リンク**: Bot の文中の `https://…` と `[ラベル](https://…)` はタップで新しいタブに開きます。今の問いに出てくる URL と項目のリンクは、決めることの下にピルとして並びます。リンクに触れてもカードはスワイプされません。`http:` / `https:` 以外と、`@` の前に名前を含む URL はリンクにしません。
- **原文とページ送り**: 「原文」には、いま答える問いの本文（無ければ今の回の Bot の最新の文）を出します。項目を作ったときの古い説明は、ほかに何も無いときだけ使います。Orca の一覧とイベントは `nextCursor` で最後のページまで読みます。
- **メディア**: カードには、いま答える問いの添付だけを出します。前の回（オーナーの返事や以前の問いより前）の添付は出しません。
- **再取得**: 右上の更新アイコンで判断待ちを取り直せます（ホーム画面の PWA で便利です）。
- **分からん・用語辞書**: 決められないときは「分からん」で理由を選んで Bot に言い直しを頼めます。知らない言葉は `LEXICON.md` に貯まり、次の問いから注が付きます。
- **受け取った Bot の最初の手順**: SWIPEDECK から届く文面には、item を進行中（`in-progress`）へ移す手順が入っています。詳しくは [docs/ASKING.md](docs/ASKING.md) の §5.1 と §6.3 を見てください。

- **スマホから HTTPS / PWA で使う場合**: ループバック起動（`127.0.0.1:4177`）のまま `tailscale serve --https=8443 http://127.0.0.1:4177` や認証付きリバースプロキシ経由で接続し、`SWIPEDECK_ALLOWED_HOSTS` にそのホスト名を指定してください（PWA インストールと Web Speech `ja-JP` 音声入力には HTTPS が必要です）。
- **エージェント向けの問い設計ガイド**: [docs/ASKING.md](docs/ASKING.md)
- **MCP・HTTP Inbox の設定例（エージェント別）**: [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)
- **セキュリティ設計と脆弱性報告**: [SECURITY.md](SECURITY.md)

---

## Repository Structure

```text
assets/    README figures (hero banner, color schemes showcase, card anatomy; light + dark)
docs/      ASKING.md — how agents should write asks, and what to do when an answer arrives
           INTEGRATIONS.md — MCP and HTTP Inbox setup per agent, and how to verify it
public/    index.html, styles.css, sw.js, manifest, icons, skin-init.js, tactile sound bank (sfx/), demo media (sandbox/)
scripts/   build.ts — client bundle, skin-init.js, and PWA icon generation
src/
  client/  card view, gestures, undo queue, fullscreen viewer, comment drawer, state, skin-init (pre-paint theme)
  mcp/     zero-dependency stdio MCP server (ask_owner / get_answer / cancel_ask)
  server/  HTTP server, security, Orca adapter, generic HTTP inbox, shared card core, ask mapping, lexicon, demo deck, bot avatars
  shared/  types, answers, clarify, links, themes, color-engine (OKLCH / WCAG)
tests/
  unit/      bun test suites
  e2e/       mobile and multi-theme headless Chrome suites
  fixtures/  fake-orca.ts — the only Orca CLI the tests ever call
```

## Roadmap (Stage 2)

- **Resumable native integrations:** hook into agent-side approval and webhook mechanisms (for example OpenClaw approvals and Hermes webhooks) so an agent can resume later instead of holding a wait open.
- **Execution-approval bridges:** route the tool / command approval hooks of coding agents (Claude Code, Codex, Cursor, and others) to SWIPEDECK cards.
- **HTTPS relay guide for cloud agents:** a documented, authenticated way for agents running in the cloud to reach a SWIPEDECK on your machine.

See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) for what works today, [docs/ASKING.md](docs/ASKING.md) for writing asks, and [SECURITY.md](SECURITY.md) for the security model.

## License

[MIT](LICENSE) © 2026 ximanuki
