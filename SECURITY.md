# Security Policy

## Threat Model

SWIPEDECK is a local-first web application and PWA designed for a single operator to triage AI agent approval queues from a desktop or mobile browser. In `LIVE` mode, decisions invoke the local Orca CLI (`orca orchestration send`) and serve local deliverable media files (images, SVGs, videos, audio).

Because it bridges a browser UI to local CLI execution and filesystem media, SWIPEDECK enforces defense in depth across every boundary.

## Security Boundaries & Defense in Depth

### 1. Loopback-Only Binding by Default
- `SWIPEDECK_HOST` defaults to `127.0.0.1` (`port 4177`).
- `DEFAULT_ALLOWED_HOSTS` is strictly restricted to loopback addresses (`localhost`, `127.0.0.1`, `[::1]`, `::1`).
- If `SWIPEDECK_HOST` is explicitly set to a non-loopback address (for example `0.0.0.0`), the server emits a clear startup security warning. Never expose SWIPEDECK directly to an untrusted LAN; place it behind an authenticated private tunnel (such as `tailscale serve`) or an authenticated HTTPS reverse proxy, and allowlist the exact public hostname via `SWIPEDECK_ALLOWED_HOSTS`.

### 2. DNS Rebinding, Origin, and CSRF Protection
- Every incoming HTTP request is checked against the Host allowlist (`DEFAULT_ALLOWED_HOSTS` + `SWIPEDECK_ALLOWED_HOSTS`). Unknown or malformed `Host` headers are rejected with `403`.
- If an `Origin` header is present on any request, it must match an allowlisted `http://` or `https://` origin.
- Every mutating request (`POST`, `PUT`, `PATCH`, `DELETE`) additionally requires:
  - an allowlisted `Origin` (or `Sec-Fetch-Site: same-origin`), and
  - a per-process 256-bit random session CSRF token in the `X-SwipeDeck-Token` header (compared in constant time via `crypto.timingSafeEqual`). The token is injected into `index.html` (`<meta name="swipedeck-token">`) with `Cache-Control: no-store`.

### 3. Safe CLI Execution & Server-Authoritative Dispatch
- External CLI calls use `Bun.spawn([orcaBin, ...args])` with an explicit `argv` array — never a shell string.
- Outgoing message bodies are written to a `mkdtemp` temporary file with mode `0600` (`--body-file`) and removed in a `finally` block.
- Before dispatching in `LIVE` mode:
  - `confirmLive: true` is required.
  - Bot names are validated against a strict regex and verified against the current live bot list (`orca bot list`).
  - Item numbers must be positive integers matching the server's cached queue card.
  - Answer text is reconstructed server-side from the cached card — client-supplied choice labels are never trusted.
  - Irreversible choices (`戻せない` with a stated reason) require `confirmIrreversible: true`.

### 4. Filesystem Media Boundary & Sandboxed Delivery
- The browser never sends filesystem paths. Media assets are registered server-side and exposed only through 128-bit random opaque IDs (`/api/media/<32-hex>`).
- Paths are validated both at registration time and again at serve time (`realpathSync` + `lstatSync` symlink checks) against:
  - Allowed canonical roots (`~/.orca`, `~/orca`, `~/Library/Application Support/orca`, OS `tmpdir()`, or explicit `SWIPEDECK_MEDIA_ROOTS`). Note that OS `tmpdir()` is included by default for local single-user convenience; on shared or multi-user hosts, set `SWIPEDECK_MEDIA_ROOTS` explicitly to restrict media serving to dedicated directories only.
  - An explicit credential/config denylist (`~/.ssh`, `~/.aws`, `~/.claude`, `~/.codex`, `~/.gemini`, `~/.config`, `~/.gnupg`, `~/.kube`, `~/.docker`) — denied even if reachable via symlink or nested under an allowed root.
  - A `.env*` filename/directory blocker and a strict media MIME extension allowlist.
- Media responses support HTTP `Range` (`200` / `206` / `416`), set `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, and serve media/SVGs with a restrictive `Content-Security-Policy` including `sandbox` so untrusted SVG markup cannot execute scripts in the application origin.
- Bot avatars (`/api/bot-avatar/:bot`) reject symlinks, enforce file-size caps and magic-byte checks for uploads, validate mascot SVGs strictly via `isSafeMascotSvg()` (rejecting any SVG containing scripts, event handlers, `<foreignObject>`, external `href`/`url()`, or missing expected CSS variables, and falling back to a generated initial tile instead of attempting lossy sanitization), and serve under a locked-down CSP (`default-src 'none'`).
- Owner lexicon writes (`LEXICON.md`) enforce the same credential denylist, refuse symlinks, and write atomically via `0600` temp file + `rename`.

### 5. Client & Service Worker Hygiene
- Client card rendering uses `textContent` and explicit DOM construction (`createElement`) — bot content is never parsed via `innerHTML`.
- The PWA Service Worker (`public/sw.js`) never caches or intercepts `/api/*` traffic.

## Reporting a Vulnerability

If you discover a security vulnerability in SWIPEDECK, please do **not** open a public issue with exploit details. Instead:

1. Use GitHub Security Advisories (**Security → Advisories → Report a vulnerability**) on `https://github.com/ximanuki/swipedeck`, or contact the maintainer privately through GitHub.
2. Include a clear description of the boundary bypassed, reproduction steps, and affected version/commit.
3. We aim to acknowledge reports promptly and coordinate a fix before public disclosure.
