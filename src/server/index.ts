// SWIPEDECK Bun HTTP server: static PWA + JSON API.
//   SWIPEDECK_HOST (default 127.0.0.1), SWIPEDECK_PORT (default 4177)
//   SWIPEDECK_ALLOWED_HOSTS  extra allowed hostnames (comma separated)
//   SWIPEDECK_MEDIA_ROOTS    media roots (path-delimiter separated)
//   SWIPEDECK_ORCA_BIN       Orca CLI path
//   SWIPEDECK_ORCA_FROM      sender handle passed as --from to `orca orchestration send` (default swipedeck)
//   SWIPEDECK_LIVE=0         hard-disable LIVE mode (queue + dispatch)
//   SWIPEDECK_DEMO=1         optional offline preview: serve the built-in sample deck and an
//                            in-memory lexicon instead of calling the Orca CLI (off by default).
//                            The UI still boots as LIVE; nothing is ever sent to a bot.
//
// The app always starts in LIVE: `?mode=` may be omitted on every route. Without
// SWIPEDECK_DEMO=1 an explicit `mode: "sandbox"` is refused, so no sample card can mix
// into a real queue by accident.
//   SWIPEDECK_ORCA_BOTS_DIR / SWIPEDECK_ORCA_ASSETS_DIR  bot.json files / Orca mascot SVGs (read only)

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { ClarifyPayload, CommentPayload, DecisionPayload, LexiconOpPayload, LexiconResponse, QueueResponse, RunMode } from "../shared/types";
import { annotateTerms } from "../shared/clarify";
import { BotAvatars, serveBotAvatar } from "./bot-avatars";
import { Lexicon, LexiconError, resolveLexiconPath } from "./lexicon";
import { buildDecisionMessage, bunRunner, checkClarify, checkDecisionShape, DispatchError, formatClarifyMessage, OrcaAdapter, resolveOrcaBin, type AdapterOptions, type Runner } from "./orca-adapter";
import { buildSandboxDeck, SANDBOX_BOTS } from "./sandbox-deck";
import { serveSandboxMedia } from "./sandbox-media";
import {
  buildAllowedHosts,
  buildMediaPolicy,
  checkMediaPath,
  guardRequest,
  isAllowedHost,
  isLoopbackHost,
  MediaRegistry,
  mintToken,
  PAGE_CSP,
  parseRange,
  SECURITY_HEADERS,
  type MediaPolicy,
} from "./security";

export const VERSION = "0.1.0";
/** JSON request bodies are tiny; 64 KiB leaves room for a long comment in UTF-8. */
export const MAX_BODY_BYTES = 64 * 1024;
const TOKEN_PLACEHOLDER = "__SWIPEDECK_TOKEN__";

/** One-line, length-capped log value: control characters (\r \n \t …) are stripped. */
export function sanitizeLogValue(value: unknown, max = 80): string {
  return String(value ?? "").replace(/[\u0000-\u001F\u007F]/g, "").slice(0, max);
}

/** Path only (no query string, no headers) so logs never carry tokens or user input. */
export function safePathname(url: string): string {
  try {
    return new URL(url).pathname.slice(0, 200);
  } catch {
    return "(bad url)";
  }
}

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".map": "application/json",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

export interface AppOptions {
  publicDir?: string;
  runner?: Runner;
  mediaPolicy?: MediaPolicy;
  allowedHosts?: Set<string>;
  token?: string;
  liveEnabled?: boolean;
  log?: (msg: string) => void;
  adapterOptions?: AdapterOptions;
  /** LEXICON.md path (default: SWIPEDECK_LEXICON_PATH, then ~/.agents/owner-lexicon/LEXICON.md). */
  lexiconPath?: string;
  /** Orca bot pictures (default: ~/.orca/bots + Orca.app assets, read only). */
  botAvatars?: BotAvatars;
  /**
   * Offline preview (default: SWIPEDECK_DEMO=1, otherwise false): the built-in sample deck and
   * memory lexicon answer every route without calling Orca, while responses say `mode: "live"`.
   */
  demoMode?: boolean;
}

export interface SelfTest {
  ok: boolean;
  checks: Record<string, boolean>;
}

export interface App {
  fetch: (req: Request) => Promise<Response>;
  token: string;
  adapter: OrcaAdapter;
  registry: MediaRegistry;
  selfTest: SelfTest;
  /** True when the server runs the offline preview (SWIPEDECK_DEMO=1 / demoMode). */
  demoMode: boolean;
  /** Demo-mode dispatches. `body` is the message LIVE would have sent (decisions on known cards). */
  sandboxLog: Array<{ kind: "decide" | "comment" | "clarify"; cardId: string; at: number; detail: string; body?: string }>;
  /** LIVE lexicon (LEXICON.md) — null when the path was refused. */
  lexicon: Lexicon | null;
  /** Demo-mode lexicon: memory only, never written to a file. */
  sandboxLexicon: Lexicon;
  /** Real Orca mascots for the bot rail, card headers and sheets (both modes). */
  avatars: BotAvatars;
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

function fail(status: number, code: string, error: string): Response {
  return json({ ok: false, code, error }, status);
}

async function readJson<T>(req: Request): Promise<T> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.toLowerCase().startsWith("application/json")) throw new DispatchError("content_type", "Content-Type must be application/json", 415);
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY_BYTES) throw new DispatchError("too_large", "body too large", 413);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) throw new DispatchError("too_large", "body too large", 413);
  try {
    return JSON.parse(new TextDecoder().decode(buf)) as T;
  } catch {
    throw new DispatchError("bad_json", "invalid JSON body", 400);
  }
}


export function createApp(opts: AppOptions = {}): App {
  const publicDir = realpathSync(opts.publicDir ?? resolve(import.meta.dir, "../../public"));
  const allowed = opts.allowedHosts ?? buildAllowedHosts();
  const token = opts.token ?? mintToken();
  const policy = opts.mediaPolicy ?? buildMediaPolicy();
  const registry = new MediaRegistry(policy);
  const runner = opts.runner ?? bunRunner(resolveOrcaBin());
  const adapter = new OrcaAdapter(runner, (p, name) => registry.register(p, name), opts.adapterOptions);
  const liveEnabled = opts.liveEnabled ?? process.env.SWIPEDECK_LIVE !== "0";
  const log = opts.log ?? (() => {});
  const demoMode = opts.demoMode ?? process.env.SWIPEDECK_DEMO === "1";
  /**
   * The backend a request runs on. The client is always LIVE; demoMode answers from the
   * sample deck. An explicit "sandbox" without demoMode is refused rather than simulated.
   */
  const backendFor = (requested: unknown): RunMode => {
    if (requested !== undefined && requested !== null && requested !== "live" && requested !== "sandbox") {
      throw new DispatchError("bad_mode", 'mode must be "live"', 400);
    }
    if (requested === "sandbox" && !demoMode) throw new DispatchError("demo_disabled", "the sample deck needs SWIPEDECK_DEMO=1", 400);
    return demoMode ? "sandbox" : "live";
  };
  const backendParam = (url: URL): RunMode => backendFor(url.searchParams.get("mode") ?? undefined);
  const sandboxLog: App["sandboxLog"] = [];
  let lexicon: Lexicon | null = null;
  let lexiconError = "";
  try {
    lexicon = new Lexicon(resolveLexiconPath(opts.lexiconPath ?? process.env.SWIPEDECK_LEXICON_PATH));
  } catch (e) {
    lexiconError = (e as Error).message;
    log(`[lexicon] ${lexiconError}`);
  }
  const sandboxLexicon = new Lexicon(null);
  const avatars = opts.botAvatars ?? new BotAvatars();
  const lexiconFor = (mode: RunMode): Lexicon => {
    if (mode === "sandbox") return sandboxLexicon;
    if (!lexicon) throw new DispatchError("lexicon_unavailable", lexiconError || "lexicon unavailable", 503);
    return lexicon;
  };
  /** Lexicon entries for annotation; a broken LIVE lexicon never blocks the queue. */
  const entriesFor = (mode: RunMode) => {
    try {
      return lexiconFor(mode).entries();
    } catch (e) {
      log(`[lexicon] ${(e as Error).message}`);
      return [];
    }
  };

  const indexPath = join(publicDir, "index.html");

  // ---- startup self-test ---------------------------------------------------
  const home = homedir();
  const checks: Record<string, boolean> = {
    indexHtml: existsSync(indexPath) && readFileSync(indexPath, "utf8").includes(TOKEN_PLACEHOLDER),
    clientBundle: existsSync(join(publicDir, "dist", "app.js")),
    manifest: existsSync(join(publicDir, "manifest.webmanifest")),
    serviceWorker: existsSync(join(publicDir, "sw.js")),
    hostAllowlist: isAllowedHost("127.0.0.1:4177", allowed) && !isAllowedHost("evil.example:4177", allowed),
    credentialDenylist: !checkMediaPath(join(home, ".ssh", "id_ed25519"), policy).ok && !checkMediaPath(join(home, ".aws", "credentials"), policy).ok,
    traversalBlocked: !checkMediaPath(join(publicDir, "..", "package.json"), policy).ok,
    tokenStrength: token.length >= 32,
    lexiconPath: lexicon !== null,
  };
  const selfTest: SelfTest = { ok: Object.values(checks).every(Boolean), checks };

  function serveIndex(): Response {
    const html = readFileSync(indexPath, "utf8").replace(TOKEN_PLACEHOLDER, token);
    return new Response(html, {
      headers: { "Content-Type": STATIC_TYPES[".html"]!, "Cache-Control": "no-store", "Content-Security-Policy": PAGE_CSP, ...SECURITY_HEADERS },
    });
  }

  function serveStatic(pathname: string): Response {
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return fail(400, "bad_path", "bad path");
    }
    if (rel.includes("\0") || rel.split("/").includes("..")) return fail(404, "not_found", "not found");
    const candidate = normalize(join(publicDir, rel));
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      return fail(404, "not_found", "not found");
    }
    if (!(real === publicDir || real.startsWith(publicDir + sep)) || !statSync(real).isFile()) return fail(404, "not_found", "not found");
    if (real === indexPath) return serveIndex();
    const type = STATIC_TYPES[extname(real).toLowerCase()];
    if (!type) return fail(404, "not_found", "not found");
    const headers: Record<string, string> = { "Content-Type": type, ...SECURITY_HEADERS };
    headers["Cache-Control"] = rel === "/sw.js" ? "no-cache" : "public, max-age=300";
    if (rel === "/sw.js") headers["Service-Worker-Allowed"] = "/";
    return new Response(Bun.file(real), { headers });
  }

  function serveMedia(id: string, req: Request): Response {
    const entry = registry.resolve(id);
    if (!entry) return fail(404, "not_found", "unknown media id");
    const headers: Record<string, string> = {
      "Content-Type": entry.mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=600",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
      "Content-Disposition": "inline",
      ...SECURITY_HEADERS,
    };
    const range = parseRange(req.headers.get("range"), entry.size);
    if (range === "unsatisfiable") {
      return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${entry.size}` } });
    }
    const file = Bun.file(entry.realPath);
    if (range) {
      return new Response(file.slice(range.start, range.end + 1), {
        status: 206,
        headers: { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}`, "Content-Length": String(range.end - range.start + 1) },
      });
    }
    return new Response(file, { headers: { ...headers, "Content-Length": String(entry.size) } });
  }

  async function queue(backend: RunMode): Promise<Response> {
    const mode: RunMode = "live";
    if (backend === "sandbox") {
      const entries = entriesFor("sandbox");
      const cards = buildSandboxDeck().map((c) => annotateTerms(c, entries));
      const bots = avatars.decorate(SANDBOX_BOTS.map((b) => ({ ...b })));
      const botAvatars = avatars.infoMap([...bots.map((b) => b.name), ...cards.map((c) => c.botName)]);
      const body: QueueResponse = { mode, cards, bots, botAvatars, fetchedAt: Date.now(), errors: [] };
      return json(body);
    }
    if (!liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled on this server (SWIPEDECK_LIVE=0)");
    try {
      const { bots: raw, cards, errors, awaitingBot } = await adapter.fetchQueue();
      const bots = avatars.decorate(raw);
      const entries = entriesFor("live");
      // Copies: the adapter's cache (used to build messages) keeps the bot's own terms.
      const shown = cards.map((c) => annotateTerms(structuredClone(c), entries));
      const botAvatars = avatars.infoMap([...bots.map((b) => b.name), ...shown.map((c) => c.botName)]);
      const body: QueueResponse = { mode, cards: shown, bots, botAvatars, fetchedAt: Date.now(), errors, awaitingBot };
      return json(body);
    } catch (e) {
      log(`[orca] /api/queue -> 502: ${(e as Error).message.slice(0, 300)}`);
      return fail(502, "orca_unavailable", (e as Error).message.slice(0, 300));
    }
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method.toUpperCase();

    if (path.startsWith("/api/")) {
      if (method === "GET" && path === "/api/health") {
        return json({ ok: selfTest.ok, version: VERSION, selfTest, liveEnabled, demoMode, media: registry.size, sandboxDispatches: sandboxLog.length });
      }
      if (method === "GET" && path === "/api/bots") {
        const backend = backendParam(url);
        if (backend === "sandbox") return json({ mode: "live", bots: avatars.decorate(SANDBOX_BOTS) });
        if (!liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled");
        try {
          return json({ mode: "live", bots: avatars.decorate(await adapter.fetchBots()) });
        } catch (e) {
          log(`[orca] ${path} -> 502: ${(e as Error).message.slice(0, 300)}`);
          return fail(502, "orca_unavailable", (e as Error).message.slice(0, 300));
        }
      }
      if (method === "GET" && path === "/api/queue") return queue(backendParam(url));
      if (method === "GET" && path.startsWith("/api/bot-avatar/")) return serveBotAvatar(path.slice("/api/bot-avatar/".length), avatars, SECURITY_HEADERS);
      if ((method === "GET" || method === "HEAD") && path.startsWith("/api/media/")) return serveMedia(path.slice("/api/media/".length), req);
      if ((method === "GET" || method === "HEAD") && path.startsWith("/api/sandbox-media/")) {
        return serveSandboxMedia(path.slice("/api/sandbox-media/".length), req, publicDir);
      }
      if (method === "POST" && path === "/api/decide") {
        const raw = await readJson<DecisionPayload>(req);
        const runMode = backendFor(raw.mode);
        if (runMode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        const p: DecisionPayload = { ...raw, mode: runMode };
        let preview: string | undefined;
        if (runMode === "sandbox") {
          // Same rules as LIVE (answers, 押さえて確定, sequences) on the static SANDBOX deck.
          const note = checkDecisionShape(p);
          const card = buildSandboxDeck().find((c) => c.id === p.cardId);
          if (card) {
            const built = buildDecisionMessage(card, p, note);
            if (built.kind === "send") preview = built.body;
          }
        }
        const result = await adapter.dispatchDecision(p, runMode);
        if (result.sandbox) {
          const detail = p.answers ? JSON.stringify(p.answers) : String(p.direction);
          sandboxLog.push({ kind: "decide", cardId: String(p.cardId), at: Date.now(), detail, ...(preview ? { body: preview } : {}) });
        }
        log(`[decide] ${demoMode ? "demo" : runMode} ${sanitizeLogValue(p.cardId)} ${sanitizeLogValue(p.answers ? "answers" : p.direction)} sent=${result.sent}`);
        return json(result);
      }
      if (method === "POST" && path === "/api/clarify") {
        const raw = await readJson<ClarifyPayload>(req);
        const runMode = backendFor(raw.mode);
        if (runMode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        const p: ClarifyPayload = { ...raw, mode: runMode };
        if (runMode === "live" && !lexicon) throw new DispatchError("lexicon_unavailable", lexiconError, 503);
        const result = await adapter.dispatchClarify(p, runMode);
        const { request, card: sentCard, ...out } = result;
        let lexiconAdded: string[] = [];
        if (result.sandbox) {
          // SANDBOX: same message rules, logged; words go to the memory lexicon only.
          const card = buildSandboxDeck().find((c) => c.id === p.cardId);
          const body = card ? formatClarifyMessage(card, request).body : undefined;
          sandboxLog.push({ kind: "clarify", cardId: String(p.cardId), at: Date.now(), detail: request.reason, ...(body ? { body } : {}) });
          if (request.unknownTerms.length) lexiconAdded = await sandboxLexicon.addUnknown(request.unknownTerms, card ? `${card.botName}#${card.itemNumber}` : "SANDBOX");
        } else if (request.unknownTerms.length && sentCard) {
          try {
            lexiconAdded = await lexicon!.addUnknown(request.unknownTerms, `${sentCard.botName}#${sentCard.itemNumber}`);
          } catch (e) {
            // The hand-off already went out; report the dictionary failure without failing it.
            log(`[lexicon] ${(e as Error).message}`);
            return json({ ...out, lexiconAdded, lexiconError: (e as Error).message });
          }
        }
        log(`[clarify] ${demoMode ? "demo" : runMode} ${sanitizeLogValue(p.cardId)} ${sanitizeLogValue(request.reason)} sent=${result.sent}`);
        return json({ ...out, lexiconAdded });
      }
      if (method === "GET" && path === "/api/lexicon") {
        const backend = backendParam(url);
        if (backend === "live" && !liveEnabled) return fail(403, "live_disabled", "LIVE mode is disabled");
        const lex = lexiconFor(backend);
        const body: LexiconResponse = { ok: true, mode: "live", persistent: lex.persistent, entries: lex.entries() };
        return json(body);
      }
      if (method === "POST" && path === "/api/lexicon") {
        const p = await readJson<LexiconOpPayload>(req);
        const mode = backendFor(p.mode);
        if (mode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        if (mode === "live" && p.confirmLive !== true) throw new DispatchError("confirm_live", "LIVE lexicon writes need confirmLive: true");
        if (typeof p.word !== "string") throw new DispatchError("bad_word", "word must be a string");
        if (p.note !== undefined && typeof p.note !== "string") throw new DispatchError("bad_note", "note must be a string");
        const lex = lexiconFor(mode);
        switch (p.op) {
          case "add":
            await lex.add(p.word, p.note, false);
            break;
          case "known":
            await lex.setKnown(p.word, true);
            break;
          case "unknown":
            await lex.setKnown(p.word, false);
            break;
          case "note":
            await lex.setNote(p.word, p.note ?? "");
            break;
          case "remove":
            await lex.remove(p.word);
            break;
          default:
            throw new DispatchError("bad_op", "op must be add, known, unknown, note or remove");
        }
        const body: LexiconResponse = { ok: true, mode: "live", persistent: lex.persistent, entries: lex.entries() };
        return json(body);
      }
      if (method === "POST" && path === "/api/comment") {
        const raw = await readJson<CommentPayload>(req);
        const runMode = backendFor(raw.mode);
        if (runMode === "live" && !liveEnabled) throw new DispatchError("live_disabled", "LIVE mode is disabled", 403);
        const p: CommentPayload = { ...raw, mode: runMode };
        const result = await adapter.dispatchComment(p, runMode);
        if (result.sandbox) sandboxLog.push({ kind: "comment", cardId: String(p.cardId), at: Date.now(), detail: String(p.text).slice(0, 80) });
        log(`[comment] ${demoMode ? "demo" : runMode} ${sanitizeLogValue(p.cardId)} sent=${result.sent}`);
        return json(result);
      }
      return fail(404, "not_found", "unknown API route");
    }

    if (method !== "GET" && method !== "HEAD") return fail(405, "method", "method not allowed");
    if (path === "/" || path === "/index.html") return serveIndex();
    return serveStatic(path);
  }

  async function fetch(req: Request): Promise<Response> {
    const denied = guardRequest(req, allowed, token);
    if (denied) {
      log(`[guard] ${req.method} ${safePathname(req.url)} -> ${denied.status} ${denied.code}: ${denied.error}`);
      return fail(denied.status, denied.code, denied.error);
    }
    try {
      return await route(req);
    } catch (e) {
      if (e instanceof DispatchError || e instanceof LexiconError) {
        log(`[dispatch] ${req.method} ${safePathname(req.url)} -> ${e.status} ${e.code}: ${e.message}`);
        return fail(e.status, e.code, e.message);
      }
      log(`[error] ${(e as Error).stack ?? e}`);
      return fail(500, "internal", "internal error");
    }
  }

  return { fetch, token, adapter, registry, selfTest, demoMode, sandboxLog, lexicon, sandboxLexicon, avatars };
}

export function startServer(opts: AppOptions & { host?: string; port?: number } = {}) {
  const app = createApp(opts);
  const hostname = opts.host ?? process.env.SWIPEDECK_HOST ?? "127.0.0.1";
  const warn = opts.log ?? ((msg: string) => console.warn(msg));
  if (!isLoopbackHost(hostname)) {
    warn(
      `[SECURITY WARNING] SWIPEDECK is binding to non-loopback host "${hostname}". ` +
        `Do not expose this server directly to an untrusted LAN — use Tailscale Serve or an authenticated HTTPS reverse proxy, ` +
        `and add the exact public hostname via SWIPEDECK_ALLOWED_HOSTS.`,
    );
  }
  const server = Bun.serve({
    hostname,
    port: opts.port ?? Number(process.env.SWIPEDECK_PORT ?? 4177),
    fetch: app.fetch,
  });
  return { app, server };
}

if (import.meta.main) {
  const { app, server } = startServer({ log: (m) => console.log(m) });
  console.log(`SWIPEDECK ${VERSION} listening on http://${server.hostname}:${server.port}${app.demoMode ? " (demo preview: sample deck, nothing is sent)" : ""}`);
  console.log(`self-test: ${app.selfTest.ok ? "PASS" : "FAIL"} ${JSON.stringify(app.selfTest.checks)}`);
  if (!app.selfTest.ok) console.error("self-test failed; run `bun run build` first");
}
