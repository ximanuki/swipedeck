<div align="center">

<img src="docs/hero-ogp.png" alt="UI Fixer v0.2.2 — Mark live UI, pause motion mid-flight, ship structured prompts to AI agents. Full-page live preview, hold-Space pan, focus-only hide (O)" width="100%" />

# UI Fixer

**Local visual feedback studio for UI, web, slides, PDF, and copy review.**<br />
Annotate screenshots, exported slide or PDF pages, live HTML prototypes, and running localhost apps (including mid-flight motion), then export structured Markdown, JSON, annotated PNGs, and focused crops for Claude Code, Codex, Antigravity, Cursor, and OpenCode Go.

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2A7B67?style=flat-square&labelColor=0D1110" alt="MIT License" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%3E%3D_22.18-2A7B67?style=flat-square&labelColor=0D1110" alt="Runtime: Node >= 22.18" /></a>
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-%3E%3D_1.1-2A7B67?style=flat-square&labelColor=0D1110" alt="Runtime: Bun >= 1.1" /></a>
  <img src="https://img.shields.io/badge/Dependencies-0-2A7B67?style=flat-square&labelColor=0D1110" alt="Zero external dependencies" />
  <img src="https://img.shields.io/badge/Bind-127.0.0.1_only-2A7B67?style=flat-square&labelColor=0D1110" alt="Bind: 127.0.0.1 only" />
  <img src="https://img.shields.io/badge/Platform-macOS_%2F_Windows_%2F_Linux-2A7B67?style=flat-square&labelColor=0D1110" alt="Platform: macOS, Windows, Linux" />
  <a href="README.ja.md"><img src="https://img.shields.io/badge/UI-EN_%2F_JA-2A7B67?style=flat-square&labelColor=0D1110" alt="UI: EN / JA" /></a>
</p>

<p>
  <strong>English</strong> | <a href="README.ja.md">日本語</a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#quick-start">Quick Start</a>
  &middot;
  <a href="#live-html-localhost-proxy-and-motion-review">Live &amp; Motion Review</a>
  &middot;
  <a href="#element-snapping">Element Schema</a>
  &middot;
  <a href="#security-and-privacy">Security</a>
</p>

</div>

---

## See it in action

<p align="center">
  <img src="docs/motion-demo.gif" alt="UI Fixer demo: two live annotations, hold-Space glide pan, the eye toggle (O) hiding canvas markers while Notes stay, adding #3 while hidden, then 0.25x slow motion with an F freeze capturing cubic-bezier(0.34, 1.56, 0.64, 1), and structured prompt export" width="100%" />
</p>

<p align="center">
  <em>Annotate live UI &rarr; hold <code>Space</code> and glide to pan, no click needed &rarr; <code>O</code> or the eye button hides canvas markers while Notes keep every note, and a note added while hidden shows only itself &rarr; eye back on &rarr; <code>0.25x</code> slow motion + <code>F</code> freeze mid-spring capturing <code>cubic-bezier(0.34, 1.56, 0.64, 1)</code> &rarr; structured Markdown/JSON export.</em>
</p>

## How it works

<p align="center">
  <img src="docs/workflow-3steps.png" alt="3-step workflow: 01 Interact and Slow-Mo, 02 Freeze and Mark, 03 Export Prompt" width="100%" />
</p>

## Why structured visual feedback?

| Plain text prompt | UI Fixer export |
| --- | --- |
| *"Move the save button to line up with the title."* | Exact bounds `[1180, 24, 132, 40] px` (`81.94%, 2.67%`), `role=button / identifier=save-button`, intent `Layout / Spacing`, plus crop PNG. |
| *"The modal bounce feels too springy halfway through."* | Live DOM selector `[data-testid="deployment-modal"]`, `modalSpring 460ms cubic-bezier(0.34, 1.56, 0.64, 1) paused 25% · speed=0.25x · frozen`, intent `Motion / Timing`. |
| Agents guess selectors and re-run multiple blind edits. | Single-pass handoff: Markdown, structured `instructions.json`, annotated PNGs, and focused annotation crops ready to paste or read from disk. |

## Core capabilities

<p align="center">
  <img src="docs/features-bento.png" alt="UI Fixer capabilities: Full-Page Live Preview and Panel Collapse (v0.2.1), Hold-Space Hand Grip and Focus-Only Hide (v0.2.2), Motion Review and Easing Capture, EN/JA 0.0px Shift and Mobile Ready" width="100%" />
</p>

- **Full-page live height (new in v0.2.1)**: HTML and `--url` screens open at **Full** height. The preset width stays, and the frame grows to the page's measured height (up to `16,384px`), so elements below the fold can be snapped and exported with exact bounds. `vh` / `dvh` / `svh` / `lvh` / `vmin` / `vmax` lengths are pinned to the preset viewport before measuring, so a `100vh` hero stays one screen tall instead of feeding a resize loop. Tall pages open in Fit Width, **Fixed** returns to the exact preset height with scrolling inside the page, the `--build-static` report behaves the same way, and measured live dimensions are reflected in exports. See [Live HTML](#live-html-localhost-proxy-and-motion-review) for pages that need **Fixed**.
- **Collapsible sidebars and Zen mode (new in v0.2.1)**: On desktop, `[` collapses Screens, `]` collapses Notes, and `\` collapses both for a full-width stage. Small pills on the stage keep the screen count, the live annotation count and a one-click **Export**, and the layout is remembered in browser storage.
- **Hold-Space glide pan and focus-only hide (new in v0.2.2)**: Hold `Space` and move the pointer to grip the hand tool and glide the canvas without clicking. It works in the Studio and while focus is inside the live preview, with no jump on the first move. `O` or the eye button hides canvas markers while Notes, counts and exports keep every annotation; adding or picking a note shows only that one, and the canvas stays hidden until you toggle it back.
- **3 screenshot annotation tools + semantic auto-select**: `V` Smart auto-selects semantic elements, `P` Element/Pin places element notes or pins, and `R` Area marks any region — hold `Shift` while dragging in `V` or `R` to lock an exact `1:1` square. Tag intent (`Layout / Spacing`, `Motion / Timing`, and more), edit or resize anytime with undo/redo, and export annotated PNGs alongside per-annotation crop images.
- **One studio for UI, web, slides, PDF, and copy**: Point it at app screenshots, slide or PDF pages exported as PNG/JPEG, or wording you want rewritten. Every note carries exact pixel and percentage bounds plus an intent tag, so the agent knows where to change what.
- **Interactive HTML and live `localhost` proxy**: Open local HTML prototypes right beside static screenshots, or proxy a running dev server (`--url http://localhost:3000`) on a separate preview origin, with Vite / Next.js HMR WebSockets relayed. Switch cleanly between **Interact (`I`)** and **Annotate (`A`)**, resize with Desktop / Tablet / Mobile presets, navigate via the Route field, and capture live DOM CSS selectors automatically.
- **Mid-flight UI motion review**: Slow CSS transitions and animations down (`1x` to `0.1x`) and freeze playback (`F`) at the exact problematic frame. Snapping an element automatically extracts active transition/animation name, duration, `cubic-bezier(...)` easing curve, and pause progress into the popover, annotation card, and Markdown/JSON export.
- **Portable single-file HTML & mobile/tablet support**: Generate a standalone offline HTML bundle (`--build-static report.html`) for iOS, iPadOS, and Android phones or tablets without exposing a local server on your network. Portrait and landscape orientations auto-refit the canvas, adapt toolbars/bottom docks/drawers, and support two-finger pinch-zoom plus Hand/Pan (`H`).
- **Numbered review rounds**: Every export is archived to `<out>/rounds/round-NNN/` while the latest copy stays at the `<out>` root. Annotation numbers never shift: deleting `#2` leaves `#1` and `#3`, and the next note becomes `#4`, across reloads and rounds.
- **Zero-dependency bilingual studio**: Pure ESM (`src/cli.mjs`) that runs on **Node.js and Bun** with **zero external npm dependencies**, zero telemetry, and zero external network calls. Switch between English and Japanese (`--lang en` / `--lang ja`, saved in browser storage) with `0.0px` layout shift and automatic `Cmd` / `Ctrl` shortcut labels for macOS, Windows, and Linux.

## Quick start

UI Fixer runs on **Node.js `>= 22.18.0`** (`npx`) or **[Bun](https://bun.sh/) `>= 1.1.0`** (`bunx`). It is a single pure-ESM CLI with zero external npm dependencies, so there is no build step.

Run directly from GitHub on any screenshot folder:

```sh
npx github:ximanuki/ui-fixer ./screenshots
bunx github:ximanuki/ui-fixer ./screenshots
```

Or add it to a project once and run the local binary with `npx ui-fixer` (it resolves `node_modules/.bin/ui-fixer`; UI Fixer is not published to the npm registry, so always install from GitHub or a packed tarball rather than by bare name):

```sh
npm install --save-dev github:ximanuki/ui-fixer
npx ui-fixer ./screenshots
```

Or clone and launch the bundled 3-screen sample workspace (dashboard PNG, interactive dashboard HTML, and slow-motion prototype):

```sh
git clone https://github.com/ximanuki/ui-fixer.git
cd ui-fixer
node src/cli.mjs ./examples/demo     # or: bun src/cli.mjs ./examples/demo
```

Open an HTML prototype directly or proxy a running local dev server:

```sh
node src/cli.mjs ./prototype.html
node src/cli.mjs --url http://localhost:3000
```

Set initial interface language, disable auto-opening a browser, change export directory, pin ports, or build a portable single-file HTML pack:

```sh
node src/cli.mjs --dir ./screenshots --lang en
node src/cli.mjs ./screenshots --lang ja --out ./report --no-open
node src/cli.mjs --url http://localhost:5173 --port 4600 --preview-port 4601
node src/cli.mjs --dir ./screenshots --build-static report.html
```

- Runs on **macOS, Windows, and Linux** with automatic modifier labels (`Cmd` on macOS, `Ctrl` on Windows and Linux) and full trackpad or mouse support.
- Binds strictly to `127.0.0.1`: the Studio and the preview each get their own loopback port (both ephemeral unless `--port` / `--preview-port` are given). It opens your browser automatically in an interactive terminal.
- `--build-static` works offline from `file://` or any device without a running server; static exports stay in browser storage until downloaded.
- Older Node.js versions exit with a clear message instead of a stack trace.

## Live HTML, localhost proxy, and motion review

Open local HTML files directly or include them alongside PNG/JPEG screenshots inside `--dir`. Relative assets are served strictly from that HTML file's directory or the selected `--dir`.

The Studio (toolbar, notes, export) and the preview frame run on **two different loopback origins**. With `--url http://localhost:3000`, the preview origin proxies the dev server at its own paths, so absolute URLs, client routing, and HMR keep working:

- Toggle **Interact (`I`)** to click tabs, open drawers, and trigger transitions inside the app, then switch to **Annotate (`A`)** to snap live DOM elements or mark regions.
- Switch between **Desktop**, **Tablet**, and **Mobile** viewport presets and jump routes directly via the **Route** field.
- **Full-page live height**: HTML and `--url` screens open in **Full** height by default. The frame keeps the preset width and grows to the page's measured height, capped at `16,384px`, so elements below the fold can be snapped and exported with exact `[x, y, w, h]` bounds. Before measuring, `vh` / `dvh` / `svh` / `lvh` / `vmin` / `vmax` lengths in the page's same-origin stylesheets and inline styles are pinned to px values of the preset viewport (`vh` units from its height, `vmin` / `vmax` from its shorter / longer side), so at `1440x900` a `100vh` hero stays `900px` tall instead of stretching with the frame. Heights derived from the viewport in any other way are not pinned: pages that set heights in script from `innerHeight`, use `height: 100%` chains (`html, body { height: 100% }`), or size themselves from Shadow DOM or cross-origin stylesheets may stretch inside the taller frame, pushing later content below the frame, or grow up to the `16,384px` cap. Use **Fixed** for those pages. Switch to **Fixed** to return to the exact preset height (for example `1440x900`) with scrolling inside the page; the original `vh` values are restored. Tall pages (height / width above `1.8`) fit to the stage width, aligned to the top, until you zoom or pan yourself.
- Element annotations on live screens automatically include a captured CSS selector alongside exact viewport coordinates.
- Vite, Next.js, and other HMR WebSockets on the preview origin are relayed to the loopback upstream with path, query, and subprotocol preserved. `Host` is rewritten to the upstream, and `Origin` is rewritten to the upstream origin only when it is the preview origin (`http://127.0.0.1:<previewPort>` or `http://localhost:<previewPort>`). A handshake with any other `Origin` is refused with `403`, and one with duplicate `Origin` headers or a malformed header (bare CR / LF, NUL, obs-fold) with `400`, before the upstream is contacted.
- `pushState` / `replaceState` / `popstate` navigation inside the app updates the Route field automatically.

### Motion review workflow

1. Adjust **Speed** from `1x` down to `0.1x` on any live HTML or `localhost` screen.
2. Press **`F`** (or click **Freeze / Resume**) to pause active and newly started CSS transitions/animations mid-flight and switch immediately to **Annotate**.
3. Click the frozen element to automatically capture transition/animation metadata (curve, duration, pause percentage, and playback speed) under the **Motion / Timing** intent tag, then press **`F`** again to resume **Interact** mode.

Try the bundled self-contained motion prototype directly in [`examples/demo/02_motion_prototype.html`](examples/demo/02_motion_prototype.html).

Hover snapping, click snapping, motion control, and route sync all travel over an origin-pinned `postMessage` channel to a small bridge script (`/__ui-fixer-bridge__.js`) that the preview injects into each page. The Studio never reaches into the frame's DOM, and the prototype's scripts cannot reach the Studio (see [Security and privacy](#security-and-privacy)).

## Example exported prompt

```md
# UI Fixer Instructions
Target: Product Dashboard & Motion Prototype
Created: 2026-12-04T10:00:00.000Z
Round: 1
Annotations: 2 across 2 screen(s)
Coordinates: top-left image pixels [x, y, w, h] and % [x, y, w, h]

## 01_dashboard.png (1440 x 900 px)

### #1 Element — button "Save changes"
- Bounds: [1180, 24, 132, 40] px / [81.94%, 2.67%, 9.17%, 4.44%]
- Element: role=button / label=Save changes / identifier=save-button
- Intent: Layout / Spacing
- Note:
  > Align the action with the right edge of the page title.

## 02_motion_prototype.html (live DOM · 1440 x 900 px)

### #2 Element — [data-testid="deployment-modal"]
- Bounds: [420, 210, 520, 320] px / [29.17%, 23.33%, 36.11%, 35.56%]
- Selector: [data-testid="deployment-modal"]
- Intent: Motion / Timing
- Motion: modalSpring 460ms cubic-bezier(0.34, 1.56, 0.64, 1) · 25% · speed=0.25x · frozen
- Note:
  > Tone down the spring overshoot to cubic-bezier(0.22, 1, 0.36, 1) and cap duration at 280ms.
```

## Element snapping

When a companion `.elements.json` file sits next to a screenshot, UI Fixer snaps to element bounding boxes and includes accessibility roles, labels, and identifiers in exported prompts. Use the bundled [Playwright helper](adapters/playwright-elements.mjs) to capture screenshots with element metadata:

```js
import { captureWithElements } from "./adapters/playwright-elements.mjs";

await captureWithElements(page, "dashboard.png", { fullPage: true });
```

See the [version 1 schema and authoring guide](adapters/ELEMENTS_SCHEMA.md) for the open JSON format and integration examples covering web, macOS, iOS, Flutter, and Figma.

## Smartphone and tablet support

UI Fixer adapts across **both portrait and landscape orientations** on iOS, iPadOS, and Android phones and tablets, refitting the canvas automatically on rotation and compacting controls on short landscape viewports:

- **Phones**: Compact top bar, pinned bottom tool dock, and slide-up Screens and Notes sheets.
- **Tablets**: Full-width stage with slide-over Screens and Notes drawers (switching to compact side-by-side panels in wider tablet landscape).
- **Touch & static export**: Supports two-finger pinch-zoom and pan, single-finger/pointer panning via Hand/Pan (`H`), and offline review via `--build-static`.

On desktop (`1025px` and wider), the Screens and Notes panels can be collapsed to give the stage the full window width. Use the panel-head buttons or `[` (Screens), `]` (Notes) and `\` (both). Collapsed panels leave small pills on the stage with the screen count, the live annotation count and a one-click **Export**. The layout is remembered in browser storage, and the shortcuts are ignored while you type in a field, inside the preview, or while a popover or dialog is open. On tablets and phones, `[` and `]` open the existing drawers instead.

## Trackpad and keyboard

UI Fixer supports trackpad gestures, pinch-zoom, single-key tool switching (`V`, `P`, `R`, `H`), a hold-`Space` hand grip, hiding canvas annotations (`O`), motion freeze/resume (`F`), and `Cmd/Ctrl+Enter` quick-save.

<details>
<summary>View all trackpad and keyboard shortcuts</summary>

| Action | Shortcut |
| --- | --- |
| Pan with a trackpad / mouse wheel | Two-finger swipe or scroll (`Shift+scroll` for horizontal) |
| Zoom | Pinch, `Cmd+scroll` (macOS), or `Ctrl+scroll` (Windows / Linux) |
| Smart selection | `V` |
| Element and pin tool | `P` |
| Area tool | `R` |
| Hand / Pan tool | `H` |
| Freeze / resume live motion | `F` |
| Lock an area to a 1:1 square | Hold `Shift` while dragging |
| Pan with a mouse or trackpad | Hold `Space` and move the pointer (no click needed) or drag; works while focus is inside the live preview too. Middle-button drag also works |
| Hide / show annotations on the canvas | `O` or the eye button in the toolbar. Notes, counts and exports keep every annotation; stays hidden as you add or pick notes (temporarily showing only the active one while editing or peeking) until you press `O` or the eye button again |
| Save the annotation popover | `Cmd+Enter` or `Ctrl+Enter` |
| Undo / redo | `Cmd+Z` / `Cmd+Shift+Z` or `Ctrl+Z` / `Ctrl+Y` |
| Paste a screenshot | `Cmd+V` or `Ctrl+V` |
| Fit / actual-size zoom | `0` / `1` |
| Hide / show the Screens panel (desktop) | `[` |
| Hide / show the Notes panel (desktop) | `]` |
| Hide / show both panels (desktop) | `\` |

</details>

## Security and privacy

Built strictly for local review: binds only to `127.0.0.1`, isolates the reviewed page on a separate preview origin, validates per-run CSRF tokens, restricts live proxying to loopback targets (`localhost`, `127.0.0.1`, `::1`), blocks path traversal and escaping symlinks, and makes zero external network or telemetry calls.

```text
 Browser tab: Studio  http://127.0.0.1:<port>            (token, export API, your notes)
   CSP frame-src <preview>; frame-ancestors 'none'; Host + Origin + Sec-Fetch-Site checks
   |
   |  postMessage only (origin-pinned both ways; no contentDocument access)
   v
 iframe: Preview      http://127.0.0.1:<preview-port>    (local HTML, proxy, bridge script)
   sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
   |
   |  HTTP proxy + WebSocket (HMR) relay, loopback only
   v
 Your dev server      http://localhost:3000
```

<details>
<summary>Security and privacy architecture details</summary>

- Both servers bind exclusively to `127.0.0.1`. The Studio and the preview are **different origins** (different ports), so scripts in a reviewed page or dev server cannot read the Studio DOM, `window.__UI_FIXER__`, the CSRF token, or any Studio response.
- The Studio only answers its own `Host` (DNS rebinding defence). Cross-origin subresource reads are refused (`Sec-Fetch-Site`), every response carries `Cross-Origin-Resource-Policy: same-origin`, and its CSP allows framing only the preview origin (`frame-src`) while forbidding being framed (`frame-ancestors 'none'`).
- Each run generates a random CSRF token, and every state-changing Studio `POST` must carry it in the `X-UI-Fixer-Token` header (otherwise `403`). When the request also carries an `Origin` or `Sec-Fetch-Site` header, an `Origin` other than the Studio origin or a `Sec-Fetch-Site` other than `same-origin` is rejected with `403`; requests without these headers (non-browser clients) are checked by the token alone. The token is removed from `window.__UI_FIXER__` right after start-up and is never sent to the preview origin; `X-UI-Fixer-Token` is stripped from proxied requests.
- The preview origin serves only local HTML, the loopback proxy, and the bridge script. It replaces upstream `X-Frame-Options` / `frame-ancestors` so the page can be framed by the Studio alone, and injects the bridge under the page's own CSP (nonce-aware).
- Studio and bridge talk only through `postMessage` with a pinned target origin and `event.source` / `event.origin` checks on both sides. Live screens use `sandbox="allow-scripts allow-same-origin allow-forms allow-popups"`; the `--build-static` srcdoc frame uses `sandbox="allow-scripts"` only.
- Live-server proxy targets are restricted to `localhost`, `127.0.0.1`, and `::1`; redirects outside the selected loopback origin are blocked. WebSocket upgrades are relayed only to that same loopback upstream.
- File reads and writes enforce path containment checks that reject traversal and escaping symlinks, including dangling symlinks on write paths.
- Uploaded images are capped at 20 MB and request bodies at 256 MiB (HTTP 413 beyond that). Round archives are created with path containment, so a `rounds` symlink that leaves `--out` is refused.
- Zero external npm dependencies, zero telemetry, and zero outbound network calls; the optional development-server proxy connects only to an explicitly selected loopback host.

</details>

## License

MIT. See [LICENSE](LICENSE).
