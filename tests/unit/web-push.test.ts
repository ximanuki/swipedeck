// Web Push from the first iPhone release, kept as a regression suite after #411 PR3 generalized it.
// Expectations updated for PR3: every push service on the allowlist, loopback http origins, encrypted
// payloads for devices that sent their keys (payload-free for first-release devices), TTL 24 h,
// 32 devices, and the NotificationHub (2 s coalescing, injectable) deciding what is new.
import { describe, expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppOptions } from "../../src/server/index";
import { isPushEndpoint, MAX_PUSH_ENDPOINT_LENGTH } from "../../src/server/notify/web-push/endpoint-policy";
import { PUSH_TTL_SECONDS } from "../../src/server/notify/web-push/sender";
import { MAX_PUSH_SUBSCRIPTIONS, PushDeviceLimitError, WebPushService } from "../../src/server/notify/web-push/service";
import { startDesk } from "../../scripts/codex-desk";
import { browserKeys, decryptAes128gcm } from "./helpers/web-push";

const endpoint = "https://web.push.apple.com/test-subscription";
const subject = "mailto:notify@example.test";
const host = "phone.example.test";
const origin = "https://" + host;
const key = "test-credential-for-the-isolated-inbox";
const fixture = (overrides: AppOptions = {}) =>
  createApp({
    providers: "inbox",
    token: "test-session",
    inboxToken: key,
    inboxStorePath: null,
    lexiconPath: null,
    historyStorePath: null,
    publicUrl: origin,
    mediaPolicy: { roots: [], denied: [] },
    notifyCoalesceMs: 0,
    log: () => {},
    ...overrides,
  });
const post = (data: unknown, extra: Record<string, string> = {}) =>
  new Request(origin + "/api/web-push", {
    method: "POST",
    headers: { host, origin, "content-type": "application/json", "X-SwipeDeck-Token": "test-session", ...extra },
    body: JSON.stringify(data),
  });
/** Lets the hub's coalescing timer (0 ms in these fixtures) fire and the sender drain. */
const settle = async (push: WebPushService | null) => {
  await Bun.sleep(5);
  await push?.idle();
};

describe("Apple Web Push — private signals", () => {
  test("requires explicit live configuration, HTTPS (or loopback), matching Origin, CSRF and the active key", async () => {
    const opts = { subject, path: null, send: async () => new Response(null, { status: 201 }) };
    for (const app of [
      fixture(),
      fixture({ demoMode: true, webPush: opts }),
      fixture({ liveEnabled: false, webPush: opts }),
    ]) {
      expect(app.webPush).toBeNull();
      expect((await app.fetch(post({ endpoint, enabled: true }))).status).toBe(404);
    }
    const app = fixture({ webPush: opts });
    const health = (await (await app.fetch(new Request(origin + "/api/health", { headers: { host } }))).json()) as any;
    expect(health.webPushKey).toBe(app.webPush!.publicKey);
    expect(JSON.stringify(health)).not.toContain(subject);
    const body = { endpoint, enabled: true, key: health.webPushKey };
    expect((await app.fetch(post(body, { origin: "http://" + host }))).status).toBe(403);
    expect((await app.fetch(post(body, { origin: "https://evil.example.test" }))).status).toBe(403);
    expect((await app.fetch(post(body, { "X-SwipeDeck-Token": "wrong" }))).status).toBe(403);
    expect((await app.fetch(post({ ...body, key: "old" }))).status).toBe(409);
    expect((await app.fetch(post({ ...body, enabled: "false" }))).status).toBe(400);
    expect((await app.fetch(post({ ...body, endpoint: "https://other.example.test/push" }))).status).toBe(400);
    expect(app.webPush!.active).toBe(false);
    const enrolled = await app.fetch(post(body));
    expect(enrolled.status).toBe(200);
    expect(((await enrolled.json()) as any).id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(app.webPush!.active).toBe(true);
    expect((await app.fetch(post({ ...body, enabled: false }))).status).toBe(200);
    expect(app.webPush!.active).toBe(false);
    app.webPush!.dispose();
  });

  test("a reverse proxy that rewrites Host still enrolls from the allowlisted HTTPS origin (P2-1)", async () => {
    const opts = { subject, path: null, send: async () => new Response(null, { status: 201 }) };
    const app = fixture({ webPush: opts });
    const body = { endpoint, enabled: true, key: app.webPush!.publicKey };
    // nginx `proxy_set_header Host $proxy_host` / Tailscale Serve style: loopback Host, public Origin.
    const proxied = await app.fetch(post(body, { host: "127.0.0.1:4177" }));
    expect(proxied.status).toBe(200);
    expect(app.webPush!.active).toBe(true);
    // An explicit :443 or a different port on the same allowlisted host is the same trust domain as the shared guard.
    expect((await app.fetch(post({ ...body, enabled: false }, { origin: origin + ":443" }))).status).toBe(200);
    // A plain-HTTP origin is still refused with the dedicated code the client turns into guidance.
    const plain = await app.fetch(post(body, { host: "127.0.0.1:4177", origin: "http://" + host }));
    expect(plain.status).toBe(403);
    expect(((await plain.json()) as any).code).toBe("push_origin");
    // An origin outside the allowlist never reaches the push route.
    const foreign = await app.fetch(post(body, { host: "127.0.0.1:4177", origin: "https://evil.example.test" }));
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as any).code).toBe("bad_origin");
    app.webPush!.dispose();
  });

  test("device count and endpoint length are bounded (P2-2)", async () => {
    const opts = { subject, path: null, send: async () => new Response(null, { status: 201 }) };
    const app = fixture({ webPush: opts });
    const key = app.webPush!.publicKey;
    const long = "https://web.push.apple.com/" + "a".repeat(MAX_PUSH_ENDPOINT_LENGTH);
    expect(isPushEndpoint(long)).toBe(false);
    expect(isPushEndpoint(long.slice(0, MAX_PUSH_ENDPOINT_LENGTH))).toBe(true);
    const tooLong = await app.fetch(post({ endpoint: long, enabled: true, key }));
    expect(tooLong.status).toBe(400);
    expect(((await tooLong.json()) as any).code).toBe("invalid_subscription");
    expect(MAX_PUSH_SUBSCRIPTIONS).toBe(32);
    for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS; i++) {
      expect((await app.fetch(post({ endpoint: endpoint + "-" + i, enabled: true, key }))).status).toBe(200);
    }
    const full = await app.fetch(post({ endpoint: endpoint + "-extra", enabled: true, key }));
    expect(full.status).toBe(409);
    expect(((await full.json()) as any).code).toBe("too_many_devices");
    // Re-registering a known device and removing one still work at the cap.
    expect((await app.fetch(post({ endpoint: endpoint + "-0", enabled: true, key }))).status).toBe(200);
    expect((await app.fetch(post({ endpoint: endpoint + "-0", enabled: false, key }))).status).toBe(200);
    expect((await app.fetch(post({ endpoint: endpoint + "-extra", enabled: true, key }))).status).toBe(200);
    expect(() => app.webPush!.register({ endpoint: endpoint + "-more" })).toThrow(PushDeviceLimitError);
    app.webPush!.dispose();
  });

  test("both Codex Desk previews ignore the regular server's push configuration", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "sd-push-desk-"));
    const env = { SWIPEDECK_DATA_DIR: tmp, SWIPEDECK_WEB_PUSH_SUBJECT: subject, TMPDIR: tmp };
    const original = Object.keys(env).map((k) => [k, process.env[k]] as const);
    try {
      Object.assign(process.env, env);
      for (const mode of ["preview", "preview-failure"] as const) {
        const desk = await startDesk({ mode });
        try {
          const health = (await fetch(new URL("/api/health", desk.url)).then((r) => r.json())) as {
            ok: boolean;
            webPushKey?: string;
          };
          expect(health.ok).toBe(true);
          expect(health.webPushKey).toBeUndefined();
          expect(existsSync(join(tmp, "web-push-state"))).toBe(false);
        } finally {
          await desk.close();
        }
      }
    } finally {
      for (const [key, value] of original) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("accepts only canonical push service URLs and valid operator contacts", () => {
    expect(isPushEndpoint(endpoint)).toBe(true);
    for (const value of [
      null,
      1,
      {},
      "",
      "https://web.push.apple.com/",
      "http://web.push.apple.com/a",
      "https://web.push.apple.com:8443/id",
      "https://web.push.apple.com.other.example/id",
      "https://user@web.push.apple.com/id",
      endpoint + "?p=1",
      endpoint + "#abc",
      endpoint + "/../test",
    ]) {
      expect(isPushEndpoint(value)).toBe(false);
    }
    expect(() => new WebPushService({ subject: "invalid", path: null }, () => {})).toThrow();
  });

  test("a new ask sends once with no open tab; a first-release device gets no payload, a v2 device an encrypted one", async () => {
    const requests: Request[] = [];
    const app = fixture({
      webPush: {
        subject,
        path: null,
        send: async (r) => {
          requests.push(r);
          return new Response(null, { status: 201 });
        },
      },
    });
    const b = { endpoint, enabled: true, key: app.webPush!.publicKey };
    for (let i = 0; i < 2; i++) expect((await app.fetch(post(b))).ok).toBe(true);
    expect(app.events.clientCount).toBe(0);
    expect(app.events.pollerActive).toBe(false);
    const ask = (n: string) =>
      app.fetch(
        new Request(origin + "/api/inbox/asks", {
          method: "POST",
          headers: { host, authorization: "Bearer " + key, "content-type": "application/json" },
          body: JSON.stringify({
            agent: "Codex",
            title: "private-project-title",
            question: "Do this?",
            options: [{ label: "Yes" }, { label: "No" }],
            idempotencyKey: "push-fixture-" + n,
          }),
        }),
      );
    const one = await ask("01");
    expect(one.ok, await one.text()).toBe(true);
    expect((await ask("01")).ok).toBe(true);
    await settle(app.webPush);
    expect(requests.length).toBe(1);
    const req = requests[0]!;
    expect(req.url).toBe(endpoint);
    expect(req.method).toBe("POST");
    expect(req.redirect).toBe("error");
    expect(await req.text()).toBe("");
    expect(req.headers.get("TTL")).toBe(String(24 * 3600));
    expect(PUSH_TTL_SECONDS).toBe(86400);
    expect(req.headers.get("Topic")).toBe("card");
    expect(req.headers.get("Content-Encoding")).toBeNull();
    expect(JSON.stringify(Object.fromEntries(req.headers.entries()))).not.toContain("private-project-title");

    // The same device re-registers with its keys (v2): the next ask is encrypted for it.
    const keys = browserKeys();
    const v2 = await app.fetch(post({ enabled: true, key: app.webPush!.publicKey, subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } } }));
    expect(v2.status).toBe(200);
    expect(app.webPush!.size).toBe(1);
    expect((await ask("02")).ok).toBe(true);
    await settle(app.webPush);
    expect(requests.length).toBe(2);
    const enc = requests[1]!;
    expect(enc.headers.get("Content-Encoding")).toBe("aes128gcm");
    const body = new Uint8Array(await enc.arrayBuffer());
    expect(Buffer.from(body).includes(Buffer.from("private-project-title"))).toBe(false);
    const payload = JSON.parse(decryptAes128gcm(body, keys).toString("utf8"));
    expect(payload).toMatchObject({ v: 1, kind: "card", count: 1, agent: "Codex" });
    expect(payload.title).toBeUndefined(); // Q6 default: showPreview is false
    expect(payload.cardId).toMatch(/^inbox:/);

    expect((await app.fetch(post({ ...b, enabled: false }))).ok).toBe(true);
    app.inbox!.create({
      agent: "Claude Code",
      title: "Later",
      question: "Open?",
      options: [{ label: "A" }, { label: "B" }],
    });
    await settle(app.webPush);
    expect(requests.length).toBe(2);
    app.webPush!.dispose();
  });

  test("persistent key and subscriptions, raw ES256 signature, expiry, rotation and 410 cleanup", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sd-notice-"));
    try {
      const path = join(dir, "push-store");
      let now = 1_800_000_000_000;
      const headers: string[] = [];
      let status = 201;
      const newManager = () =>
        new WebPushService(
          {
            subject,
            path,
            now: () => now,
            sleep: async () => {},
            send: async (req) => {
              headers.push(req.headers.get("Authorization")!);
              return new Response(null, { status });
            },
          },
          () => {},
        );
      const first = newManager();
      const { id } = first.register({ endpoint });
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
      const push = newManager();
      expect(push.publicKey).toBe(first.publicKey);
      const delivery = { payload: { v: 1, kind: "card", count: 1, badge: 1, urgent: false } as const, topic: "card" as const, urgency: "normal" as const, tag: "cards", path: "/" };
      await push.deliver(id, delivery);
      const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(headers[0]!)!;
      const pub = Buffer.from(m[4]!, "base64url");
      expect(pub.length).toBe(65);
      expect(pub[0]).toBe(4);
      const jwt = JSON.parse(Buffer.from(m[2]!, "base64url").toString());
      expect(jwt).toEqual({ aud: "https://web.push.apple.com", sub: subject, exp: now / 1000 + 43200 });
      const pk = createPublicKey({
        format: "jwk",
        key: {
          crv: "P-256",
          kty: "EC",
          x: pub.subarray(1, 33).toString("base64url"),
          y: pub.subarray(33).toString("base64url"),
        },
      });
      expect(
        verify(
          "sha256",
          Buffer.from(m[1] + "." + m[2]),
          { key: pk, dsaEncoding: "ieee-p1363" },
          Buffer.from(m[3]!, "base64url"),
        ),
      ).toBe(true);
      now += 3599_000;
      status = 503;
      await push.deliver(id, delivery);
      // 503: one retry after Retry-After, with the same reused token.
      expect(headers.length).toBe(3);
      expect(headers[1]).toBe(headers[0]);
      expect(push.active).toBe(true);
      now += 2000;
      status = 410;
      await push.deliver(id, delivery);
      expect(headers[3]).not.toBe(headers[0]);
      expect(push.active).toBe(false);
      expect(newManager().active).toBe(false);
      expect(readFileSync(path, "utf8")).not.toContain(endpoint);
      writeFileSync(path, "not-json");
      expect(newManager).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Orca starts only for opted-in subscribers; baseline, repeats and completions stay quiet", async () => {
    const log: string[] = [];
    let n = 0;
    const app = fixture({
      providers: "all",
      runner: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, result: { bots: [] } }), stderr: "" }),
      webPush: {
        subject,
        path: null,
        send: async (r) => {
          n++;
          throw Error(r.url);
        },
      },
      log: (s) => log.push(s),
    });
    const push = app.webPush!;
    expect(app.events.pollerActive).toBe(false);
    push.register({ endpoint });
    expect(app.events.pollerActive).toBe(true);
    // The adapter reports pending cards; the hub compares their keys.
    const observe = app.adapter.onPendingCards!;
    const cards = (bot: string, keys: string[]) => keys.map((key) => ({ key, cardId: `orca:${bot}:1`, agent: bot, title: "t" }));
    const poll = (m: Map<string, Set<string> | null>) =>
      observe(new Map([...m].map(([bot, ids]) => [bot, ids ? cards(bot, [...ids]) : null])));
    const first = new Map([
      ["one", new Set(["1"])],
      ["two", new Set(["4"])],
    ]);
    poll(first);
    poll(first);
    poll(
      new Map([
        ["one", new Set<string>()],
        ["two", null],
      ]),
    );
    // Nothing new so far (checked synchronously: the real background poll must not interleave here).
    expect(app.notifyHub!.queuedCount).toBe(0);
    expect(n).toBe(0);
    // A transient provider error after an empty queue must not hide the next ask.
    poll(
      new Map([
        ["one", null],
        ["two", null],
      ]),
    );
    poll(
      new Map([
        ["one", new Set(["2"])],
        ["two", null],
      ]),
    );
    await settle(push);
    // An empty list between two successful snapshots is not a resolution.
    poll(new Map());
    poll(
      new Map([
        ["one", new Set(["2"])],
        ["two", new Set(["4"])],
      ]),
    );
    await settle(push);
    // One notification: the send that threw is tried once more (EVAL_411_PR3 P2-1), never a third time.
    expect(n).toBe(2);
    expect(log.join(" ")).not.toContain(endpoint);
    push.unregister(endpoint);
    expect(app.events.pollerActive).toBe(false);
    expect(app.adapter.onPendingCards).toBeUndefined();
    push.dispose();
    app.events.closeAll();
  });

  test("a newly connected bot's first question notifies, an unread initial snapshot does not", async () => {
    let deliveries = 0;
    const app = fixture({
      providers: "all",
      runner: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, result: { bots: [] } }), stderr: "" }),
      webPush: {
        subject,
        path: null,
        send: async () => {
          deliveries++;
          return new Response(null, { status: 201 });
        },
      },
    });
    const push = app.webPush!;
    push.register({ endpoint });
    const card = (key: string) => [{ key, cardId: "orca:x:1", agent: "x", title: "t" }];
    const hub = app.notifyHub!;
    hub.observeOrca(new Map([["existing", null]]));
    const initial = new Map([["existing", card("old")]]);
    hub.observeOrca(initial);
    await settle(push);
    expect(deliveries).toBe(0);
    const joined = new Map([...initial, ["new", card("question")] as const]);
    hub.observeOrca(joined);
    hub.observeOrca(joined);
    await settle(push);
    expect(deliveries).toBe(1);
    push.dispose();
    app.events.closeAll();
  });

  test("a real Orca poll with no SSE client signals a new event, not changes to progress", async () => {
    let eventId = "before",
      inProgress = 0,
      delivered = 0,
      fail = false;
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const app = fixture({
      providers: "orca",
      ssePollMs: 60_000,
      webPush: {
        subject,
        path: null,
        send: async () => {
          delivered++;
          return new Response(null, { status: 201 });
        },
      },
      runner: async (args) => {
        if (args[0] === "worktree" && args[1] === "ps") return ok({ worktrees: [] });
        if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Studio", paused: false }] });
        if (args.slice(0, 3).join(" ") === "bot item list") {
          if (fail) throw Error("offline");
          return ok({ items: [{ number: 27, question: { eventId } }], counts: { in_progress: inProgress } });
        }
        throw Error("Only the read-only fixture probes should run");
      },
    });
    try {
      app.webPush!.register({ endpoint });
      expect(app.events.clientCount).toBe(0);
      // Complete the initial snapshot, then drive the actual adapter without timer dependence.
      await app.providerRegistry.fingerprint();
      inProgress = 3;
      await app.providerRegistry.fingerprint();
      fail = true;
      await app.providerRegistry.fingerprint();
      fail = false;
      await app.providerRegistry.fingerprint();
      await settle(app.webPush);
      expect(delivered).toBe(0);
      eventId = "new-question";
      await app.providerRegistry.fingerprint();
      await app.providerRegistry.fingerprint();
      await settle(app.webPush);
      expect(delivered).toBe(1);
      const reader = app.events.open()!.getReader();
      app.webPush!.unregister(endpoint);
      expect(app.events.pollerActive).toBe(true);
      await reader.cancel();
      expect(app.events.pollerActive).toBe(false);
    } finally {
      app.webPush!.dispose();
      app.events.closeAll();
    }
  });

  test("Orca history-only re-asks notify once, ordinary comments and answers do not", async () => {
    const ask = (id: string) => ({ id, kind: "commented", data: { ask: { questions: [{ prompt: "Next?" }] } } });
    const reply = (id: string, answers: string) => ({
      id,
      kind: "commented",
      actor: { kind: "owner" },
      data: { answers },
    });
    const history: unknown[] = [ask("h2")];
    let revision = "h2",
      deliveries = 0,
      reads = 0,
      unavailable = false;
    const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
    const item = { number: 7, owner: { name: "Studio" }, status: "needs_you" };
    const app = fixture({
      providers: "orca",
      ssePollMs: 60_000,
      webPush: {
        subject,
        path: null,
        send: async () => {
          deliveries++;
          return new Response(null, { status: 201 });
        },
      },
      runner: async (args) => {
        const op = args.slice(0, 3).join(" ");
        if (args[0] === "worktree") return ok({ worktrees: [] });
        if (args[0] === "bot" && args[1] === "list") return ok({ bots: [{ id: "1", name: "Studio", paused: false }] });
        if (op === "bot item list") return ok({ items: [{ ...item, lastEventId: revision }] });
        if (op === "bot item show") {
          reads++;
          if (unavailable) throw Error("unavailable");
          return ok({ item, events: history });
        }
        throw Error("Unexpected fixture command");
      },
    });
    const poll = async () => {
      await app.providerRegistry.fingerprint();
      await settle(app.webPush);
    };
    try {
      await poll();
      expect(reads).toBe(0);
      app.webPush!.register({ endpoint });
      await poll();
      history.push(reply("h3", "h2"), ask("h4"));
      revision = "h4";
      await poll();
      expect(deliveries).toBe(1);
      const before = reads;
      await poll();
      expect(reads).toBe(before);
      history.push({ id: "h5", kind: "commented", data: { text: "Progress" } });
      revision = "h5";
      await poll();
      history.push(reply("h6", "h4"));
      revision = "h6";
      await poll();
      expect(deliveries).toBe(1);
      history.push(ask("h7"));
      revision = "h7";
      unavailable = true;
      await poll();
      expect(deliveries).toBe(1);
      unavailable = false;
      await poll();
      await poll();
      expect(deliveries).toBe(2);
    } finally {
      app.webPush!.dispose();
      app.events.closeAll();
    }
  });

  test("worker displays fixed copy for a payload-free push, focuses the current inbox or opens its origin", async () => {
    const handlers = new Map<string, (e: any) => void>(),
      opened: string[] = [],
      messages: unknown[] = [];
    let tabs: any[] = [];
    let shown = "",
      closed = false,
      focused = false;
    const worker = {
      location: { origin },
      navigator: { language: "ja-JP" },
      addEventListener: (k: string, fn: (e: any) => void) => handlers.set(k, fn),
      registration: {
        pushManager: { getSubscription: async () => ({ endpoint }) },
        showNotification: async (title: string, options: any) => {
          shown = title + options.body;
        },
      },
      clients: { matchAll: async () => tabs, openWindow: async (u: string) => opened.push(u) },
    };
    const sw = readFileSync(join(import.meta.dir, "../../public/sw.js"), "utf8");
    new Function("self", sw)(worker);
    let work: Promise<unknown> | undefined;
    const event = {
      data: { text: () => "private text" },
      notification: {
        data: {},
        close: () => {
          closed = true;
        },
      },
      waitUntil: (p: Promise<unknown>) => {
        work = p;
      },
    };
    handlers.get("push")!(event);
    await work;
    // Not a valid message (and never displayed): the fixed text.
    expect(shown).toBe("SwipeDeck新しい質問が届きました。");
    handlers.get("push")!({ ...event, data: null });
    await work;
    expect(shown).toBe("SwipeDeck新しい質問が届きました。");
    tabs = [{ url: origin + "/unrelated" }];
    handlers.get("notificationclick")!(event);
    await work;
    expect(closed).toBe(true);
    expect(opened).toEqual([origin + "/"]);
    tabs = [
      {
        url: origin + "/?theme=onair",
        focus: async () => {
          focused = true;
        },
        postMessage: (v: unknown) => messages.push(v),
      },
    ];
    handlers.get("notificationclick")!(event);
    await work;
    expect(focused).toBe(true);
    expect(messages).toEqual([{ type: "swipedeck:open-inbox" }]);
    expect(opened.length).toBe(1);
  });
});
