# Security Policy

## Threat Model

SWIPEDECK is a local-first web application and PWA designed for a single operator to triage AI agent approval queues from a desktop or mobile browser. In `LIVE` mode, decisions can invoke the local Orca CLI (`orca orchestration send`), settle generic HTTP Inbox / MCP asks, stream live updates over SSE, and serve local deliverable media files (images, SVGs, videos, audio, PDFs).

Because it bridges a browser UI to local CLI execution, agent RPCs, and filesystem media, SWIPEDECK enforces defense in depth across every boundary.

## Security Boundaries & Defense in Depth

### 1. Loopback-Only Binding by Default
- `SWIPEDECK_HOST` defaults to `127.0.0.1` (`port 4177`).
- `DEFAULT_ALLOWED_HOSTS` is strictly restricted to loopback addresses (`localhost`, `127.0.0.1`, `[::1]`, `::1`).
- If `SWIPEDECK_HOST` is explicitly set to a non-loopback address (for example `0.0.0.0`), the server emits a clear startup security warning. Never expose SWIPEDECK directly to an untrusted LAN; place it behind an authenticated private tunnel (such as `tailscale serve`) or an authenticated HTTPS reverse proxy, and allowlist the exact hostname via `SWIPEDECK_ALLOWED_HOSTS`.

### 2. DNS Rebinding, Origin, CSRF, and Live SSE Guards
- Every incoming HTTP request is checked against the Host allowlist (`DEFAULT_ALLOWED_HOSTS` + `SWIPEDECK_ALLOWED_HOSTS`). Unknown or malformed `Host` headers are rejected with `403`.
- If an `Origin` header is present on any request, it must match an allowlisted `http://` or `https://` origin.
- Every mutating browser request (`POST`, `PUT`, `PATCH`, `DELETE` — including `/api/decide`, `/api/clarify`, `/api/comment`, `/api/lexicon`, and `/api/test-card`) additionally requires:
  - an allowlisted `Origin` (or `Sec-Fetch-Site: same-origin`), and
  - a per-process 256-bit random session CSRF token in the `X-SwipeDeck-Token` header (compared in constant time via `crypto.timingSafeEqual`). The token is injected into `index.html` (`<meta name="swipedeck-token">`) with `Cache-Control: no-store`.
- **Live SSE (`GET /api/events`):** Guarded by `guardRequest` (Host + Origin allowlist), refused (`403`) when LIVE is disabled (outside demo mode), and capped at `SSE_MAX_CLIENTS = 32` concurrent streams (`429 too_many_streams`) so runaway tabs cannot exhaust local sockets or timers. Every keepalive timer, subscription, and Orca fingerprint poller is released on client abort or stream cancel; Orca polling stops immediately when client count drops to `0`, unless a device is subscribed to the optional Apple Web Push (then the same 10 s poller keeps running; see "Optional Apple Web Push" below).

### 3. Safe CLI Execution & Server-Authoritative Dispatch
- External CLI calls use `Bun.spawn([orcaBin, ...args])` with an explicit `argv` array — never a shell string.
- Outgoing message bodies are written to a `mkdtemp` temporary file with mode `0600` (`--body-file`) and removed in a `finally` block.
- Before dispatching in `LIVE` mode:
  - `confirmLive: true` is required.
  - Bot names are validated against a strict shared rule (`BOT_NAME_RE`) and verified against the current live bot list (`orca bot list`).
  - Item numbers must be positive integers matching the server's cached queue card.
  - Answer text is reconstructed server-side from the cached card — client-supplied choice labels are never trusted.
  - Irreversible choices (`戻せない` / `Irreversible` with a stated reason) require `confirmIrreversible: true`.

### 4. Filesystem Media, State, and `config.env` Boundaries
- **Media delivery:** The browser never sends filesystem paths. Media assets are registered server-side and exposed only through 128-bit random opaque IDs (`/api/media/<32-hex>`). Paths are validated both at registration time and again at serve time (`realpathSync` + `lstatSync` symlink checks) against:
  - Allowed canonical roots (`~/.orca/bots`, `~/orca`, `~/Library/Application Support/orca`, OS `tmpdir()`, or explicit `SWIPEDECK_MEDIA_ROOTS`). Under `~/.orca`, least-privilege scope enforcement permits only `~/.orca/bots/<bot>/{memory,work,scratch,tmp,artifacts,outputs,deliverables}/**` and top-level `~/.orca/bots/<bot>/*.md` — never `~/.orca` as a whole, dot-prefixed segments, `.json` (`bot.json`, `config.json`), credentials, tokens, sessions, or DB files. On shared or multi-user hosts, set `SWIPEDECK_MEDIA_ROOTS` explicitly to restrict media serving to dedicated directories only.
  - An explicit credential/config denylist (`~/.ssh`, `~/.aws`, `~/.claude`, `~/.codex`, `~/.gemini`, `~/.config`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.swipedeck`, `.netrc`, `.npmrc`, `.git-credentials`, `Library/Keychains`) — denied even if reachable via symlink or nested under an allowed root.
  - A `.env*` / hidden-dot-segment / key-and-DB blocker (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_*`, `*.db`, `*.sqlite*`, `bot.json`, `config.json`, etc.), raw/percent-encoded traversal refusal (`..`, `%2e%2e`, NUL), and a strict media MIME extension allowlist. Bot reply attachment IDs persist in `<data dir>/bot-reply-attachments.json` (`0600`) and re-validate every boundary via `lstatSync` + `realpathSync` on both preview and download.
- Media responses support HTTP `Range` (`200` / `206` / `416`), set `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, and serve media/SVGs with a restrictive `Content-Security-Policy` including `sandbox` so untrusted SVG markup cannot execute scripts in the application origin.
- **Bot avatars (`/api/bot-avatar/:bot`):** Reject symlinks, enforce file-size caps and magic-byte checks for uploads, validate Orca mascot SVGs strictly via `isSafeMascotSvg()` (rejecting scripts, event handlers, `<foreignObject>`, external `href`/`url()`, or missing expected CSS variables, and falling back to built-in geometric agent icons or generated initial tiles), and serve under a locked-down CSP (`default-src 'none'`).
- **Owner lexicon (`~/.swipedeck/lexicon.md` or existing `~/.agents/owner-lexicon/LEXICON.md`):** Enforces the same credential denylist, refuses symlinks, requires an absolute `.md` path, and writes atomically via `0600` temp file + `rename`.
- **`~/.swipedeck/config.env` (`src/server/config-env.ts`):** Must pass `checkStatePath` (absolute, no `..`, outside credential directories), must be a regular non-symlink file (`lstatSync`) of at most `64 KiB`, and applies **only `SWIPEDECK_*` keys** that are not already set in the process environment. Values are never logged or printed (only key names are reported by `swipedeck doctor`).
- **Atomic stores & read-only fallback (`inbox.ts`, `history.ts`):** Both `~/.swipedeck/inbox.json` and `~/.swipedeck/history.json` write atomically (`0600` temp file in `0700` dir + `rename`) and refuse symlinks. If an existing store cannot be parsed, SWIPEDECK moves it aside (`*.unreadable-<timestamp>`) instead of overwriting it. If that backup rename also fails:
  - `inbox.ts` sets `storeReadOnly = true` and refuses mutating operations with `503 store_readonly` so unreadable data is never clobbered.
  - `history.ts` sets `readOnly = true` and keeps new entries in memory only, never overwriting the file.
  - In `inbox.ts`, if `persist()` fails during `create`, `settle`, or `cancel`, all in-memory state mutations are rolled back and the route returns `503 store_write_failed`; long-poll waiters and SSE change notifications fire only after a successful disk write.

### 5. Client Rendering & Service Worker Hygiene
- Client card rendering — including card prose, glossary terms, links, and **collapsible code/diff blocks** (`renderCodeBlock` in `src/client/card-view.ts`) — constructs every node with `document.createElement` and `textContent`. Untrusted agent content, diff lines, and user notes are never parsed via `innerHTML`.
- Links are sanitized on both server and client: only `http:` / `https:` URLs without embedded `user:password@` credentials become clickable links (`target="_blank" rel="noopener noreferrer"`).
- The PWA Service Worker (`public/sw.js`, versioned with a deterministic content hash `swipedeck-<hash>`) never caches or intercepts `/api/*` or `/mcp` traffic. It stores a version-matched application shell without the CSRF meta tag. Offline launch offers a retry. A live queue is fetched before any cards are shown. The worker bypasses unknown pages, authenticated requests and byte ranges. It only removes older caches matching the SwipeDeck version pattern.

**Optional Web Push.** Disabled until the owner configures a VAPID contact (`SWIPEDECK_WEB_PUSH_SUBJECT`); nothing is sent to a push service otherwise. Installed iOS web apps and desktop / Android browsers with Web Push can enroll; the Android app never does. The browser writes via `POST /api/web-push` using the UI's Host/Origin and CSRF checks plus an allowlisted HTTPS Origin, or plain `http` on a loopback host (a reverse proxy may rewrite `Host`). Treat access to this UI as owner access. The server sends only to canonical HTTPS endpoints on `web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com` and `<one label>.notify.windows.com` (a constant in the code, not configurable), with default ports, no userinfo, no encoded path separators, `redirect: "error"`, `credentials: "omit"` and a 10 s timeout. Each notification is encrypted per device (RFC 8291 `aes128gcm`, VAPID RFC 8292). By default (`showPreview: false` in `<dataDir>/notify-settings.json`, written atomically with mode `0600`, symlink-refused, browser CSRF + Origin guarded, never modifiable via agent Bearer tokens), the encrypted payload carries only the sender name, card/chat id, count, waiting badge, and oldest waiting age (`oldestWaitingSec`) — question titles, bodies, reply excerpts, and attachments are omitted from the payload itself. Only when the owner explicitly enables previews (`showPreview: true`) does the payload include a clipped question title or first 80 characters of a reply (attachments, URLs, and paths are never included). The push service cannot read it; it sees the delivery time and size, the subscription endpoint, the operator contact and the VAPID public key, and, as with any outbound HTTPS request, the sending server's public IP address and its HTTP `User-Agent` (the Bun runtime's default, e.g. `Bun/1.x`). Undelivered alerts expire after 24 hours (`TTL: 86400`) and are replaced by a newer one of the same kind (`Topic`). Subscriptions are capped at 32 devices and 2 KiB per endpoint; expired ones (404/410) are deleted. The private signing key, the endpoints and the per-device `p256dh` / `auth` keys live only in the data directory's `web-push-state` (0600 on Unix; refused when group/world-readable, a symlink, or inside a git work tree) and never appear in logs, API responses or errors. A tap only opens a card or chat; it never answers. Outbound pushes cannot be sent while the host machine is asleep. Removing `SWIPEDECK_WEB_PUSH_SUBJECT` and restarting the server stops sending; deleting `<dataDir>/notify-settings.json` resets notification preferences to defaults. See [iPhone setup](docs/IPHONE.md).

### 6. Agent Inbox (`/api/inbox/*`) and Streamable HTTP MCP (`/mcp`)
SWIPEDECK separates browser UI credentials from programmatic agent credentials:

| Entry point | Caller | Authentication |
|---|---|---|
| Browser UI and `/api/*` (except `/api/inbox/*`) | The phone / desktop PWA | Host allowlist + Origin check + per-process CSRF token (`X-SwipeDeck-Token`) on mutations |
| `/api/inbox/*` (`asks`, `lexicon`) | AI agents (stdio MCP bridge, CLI, CI, webhooks) | Host allowlist + Origin check (when present) + `Authorization: Bearer <inbox token>` |
| `/mcp` (Streamable HTTP MCP) | AI agents connecting directly over HTTP | Host allowlist + `Authorization: Bearer <inbox token>` + strict same-host `Origin` check (`Origin` host must equal `Host`, else `403 bad_origin`) |

The CSRF token cannot open `/api/inbox/*` or `/mcp`, and the inbox Bearer token cannot call the browser decision APIs (`/api/decide`, `/api/clarify`, `/api/comment`, `/api/test-card`). Decisions are still only ever made from the UI.

- **Inbox token validation:** Resolved in priority order: startup option → `SWIPEDECK_INBOX_TOKEN` → token file (`SWIPEDECK_INBOX_TOKEN_FILE`, default `~/.swipedeck/inbox-token`).
  - When supplied via `SWIPEDECK_INBOX_TOKEN`, the value is strictly validated: **at least 32 characters** (`INBOX_TOKEN_MIN_CHARS = 32`) with **no whitespace or ASCII control characters**. An invalid token fails startup with an error message that never echoes the token.
  - When minted to disk on first start, SWIPEDECK generates 256-bit `crypto.randomBytes(32)` in a `0700` directory with mode `0600` via exclusive temp file + hard link (`linkSync`) so concurrent starts agree on one token. Symlinks and non-regular files are refused; loose permissions are tightened to `0600`.
- **Constant-time check & zero disclosure:** Tokens are compared with `crypto.timingSafeEqual`. Missing and wrong tokens both return `401 unauthorized`. The token never appears in `index.html`, `/api/health`, API responses, `swipedeck doctor` output, or server logs (`swipedeck token` outputs the raw value only when `--print` is explicitly passed). Every method, including `GET /api/inbox/lexicon`, requires the Bearer token.
- **Streamable HTTP `/mcp` hardening:**
  - Any request carrying a browser `Origin` whose `host` (hostname + port) does not exactly match the request's `Host` header is rejected with `403 bad_origin`, blocking cross-origin browser pages and DNS rebinding from invoking MCP tools.
  - Only `POST` (with `Content-Type: application/json`, body `≤ 64 KiB`, and supported `MCP-Protocol-Version` if supplied) and stateless `DELETE` are accepted; `GET /mcp` returns `405` (`Allow: POST, DELETE`).
  - Tool calls execute in-process against the server's own guarded inbox routes, propagating `req.signal` so disconnected HTTP clients terminate long-poll waits cleanly.
- **Media & limits:** Inbox `media: [{ path }]` goes through the same `MediaRegistry` / `checkMediaPath` boundary as Orca attachments (section 4). Rejected files are reported in `warnings` by index only (no existence oracle), and API responses return filenames, never paths. JSON bodies are capped at 64 KiB, pending inbox cards at 200 (`429`), single long-poll waits at 120 s, and `expiresAt` / `timeoutSeconds` clamped to 5 s–7 d.
- **Stdio MCP bridge (`src/mcp/index.ts` / `swipedeck mcp`):** Writes only JSON-RPC lines to stdout and logs to stderr. `SWIPEDECK_URL` accepts only `http:` / `https:` without embedded credentials and warns on stderr if plain `http:` targets a non-loopback host. The token is never included in tool results or error messages.

### 7. Standalone Android Wrapper (`android/`)
The optional Android app (`com.ximanuki.swipedeck`) enforces strict transport, WebView, and JS-bridge boundaries:

- **Server URL validation (`ServerUrlValidator.kt`):** Accepts valid `https://` URLs without embedded credentials (`user:pass@`), backslashes, queries, fragments, whitespace, or control characters. Cleartext `http://` is permitted **only** for loopback (`localhost`, `127.0.0.0/8`, `[::1]`), RFC1918 private LAN (`10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`), and Tailscale CGNAT (`100.64.0.0/10`); all public `http://` hosts and dangerous schemes (`javascript:`, `file:`, `content:`, `data:`) are rejected. `network_security_config.xml` trusts only Android system CAs (no user-CA trust bypass), while application-layer validation + `MIXED_CONTENT_NEVER_ALLOW` block public cleartext traffic.
- **Hardened WebView host (`SwipedeckWebView.kt` & `OriginGuard.kt`):**
  - Disables `allowFileAccess`, `allowContentAccess`, and `javaScriptCanOpenWindowsAutomatically`, and enforces `MIXED_CONTENT_NEVER_ALLOW` plus Android Safe Browsing.
  - Keeps only exact same-origin URLs inside the WebView. External `http(s)://` links (including `target="_blank"` via `onCreateWindow`) are validated and delegated to the system browser (`Intent.ACTION_VIEW`), while dangerous schemes (`javascript:`, `file:`, `content:`, `data:`, `intent:`) are blocked.
  - `HealthChecker.kt` disables HTTP redirects (`instanceFollowRedirects = false`) and caps response reads at 64 KiB.
- **Origin-checked `@JavascriptInterface` (`AndroidVoiceBridge.kt`):**
  - Privileged calls (`startVoice`, `stopVoice`, `setThemeMode`) and JS callback deliveries (`__swipedeckAndroidVoiceResult`, `__swipedeckAndroidVoiceError`, `__swipedeckAndroidVoiceEnd`) execute on the main thread **only** after verifying that the active `webView.url` strictly matches the configured SWIPEDECK server origin (`scheme`, `host`, and effective `port`).
  - Voice language tags are sanitized against a strict ASCII BCP-47 allowlist, and recognized text is serialized with `JSONObject.quote(...)` before `evaluateJavascript`.
  - Cloud backup and device transfer are disabled (`allowBackup="false"`, `data_extraction_rules.xml` excludes root) so saved server URLs are not backed up externally.

## Reporting a Vulnerability

If you discover a security vulnerability in SWIPEDECK, please do **not** open a public issue with exploit details. Instead:

1. Use GitHub Security Advisories (**Security → Advisories → Report a vulnerability**) on `https://github.com/ximanuki/swipedeck`, or contact the maintainer privately through GitHub.
2. Include a clear description of the boundary bypassed, reproduction steps, and affected version/commit.
3. We aim to acknowledge reports promptly and coordinate a fix before public disclosure.
