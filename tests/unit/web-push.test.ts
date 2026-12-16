import { describe, expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppOptions } from "../../src/server/index";
import { isAppleEndpoint, MAX_PUSH_DEVICES, MAX_PUSH_ENDPOINT_LENGTH, PUSH_TTL_SECONDS, PushDeviceLimitError, WebPush } from "../../src/server/web-push";
import { startDesk } from "../../scripts/codex-desk";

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
    log: () => {},
    ...overrides,
  });
const post = (data: unknown, extra: Record<string, string> = {}) =>
  new Request(origin + "/api/web-push", {
    method: "POST",
    headers: { host, origin, "content-type": "application/json", "X-SwipeDeck-Token": "test-session", ...extra },
    body: JSON.stringify(data),
  });

describe("Apple Web Push — private signals", () => {
  test("requires explicit live configuration, HTTPS, matching Origin, CSRF and the active key", async () => {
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
    expect((await app.fetch(post(body))).status).toBe(200);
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
    expect(isAppleEndpoint(long)).toBe(false);
    expect(isAppleEndpoint(long.slice(0, MAX_PUSH_ENDPOINT_LENGTH))).toBe(true);
    const tooLong = await app.fetch(post({ endpoint: long, enabled: true, key }));
    expect(tooLong.status).toBe(400);
    expect(((await tooLong.json()) as any).code).toBe("invalid_subscription");
    expect(MAX_PUSH_DEVICES).toBe(20);
    for (let i = 0; i < MAX_PUSH_DEVICES; i++) {
      expect((await app.fetch(post({ endpoint: endpoint + "-" + i, enabled: true, key }))).status).toBe(200);
    }
    const full = await app.fetch(post({ endpoint: endpoint + "-extra", enabled: true, key }));
    expect(full.status).toBe(409);
    expect(((await full.json()) as any).code).toBe("push_limit");
    // Re-registering a known device and removing one still work at the cap.
    expect((await app.fetch(post({ endpoint: endpoint + "-0", enabled: true, key }))).status).toBe(200);
    expect((await app.fetch(post({ endpoint: endpoint + "-0", enabled: false, key }))).status).toBe(200);
    expect((await app.fetch(post({ endpoint: endpoint + "-extra", enabled: true, key }))).status).toBe(200);
    expect(() => app.webPush!.setSubscription(endpoint + "-more", true)).toThrow(PushDeviceLimitError);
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

  test("accepts only canonical Apple Web Push URLs and valid operator contacts", () => {
    expect(isAppleEndpoint(endpoint)).toBe(true);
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
      expect(isAppleEndpoint(value)).toBe(false);
    }
    expect(() => new WebPush({ subject: "invalid", path: null }, () => {})).toThrow();
  });

  test("a new ask sends once with no open tab and no payload, retries and duplicate registration do not send", async () => {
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
    const ask = () =>
      app.fetch(
        new Request(origin + "/api/inbox/asks", {
          method: "POST",
          headers: { host, authorization: "Bearer " + key, "content-type": "application/json" },
          body: JSON.stringify({
            agent: "Codex",
            title: "private-project-title",
            question: "Do this?",
            options: [{ label: "Yes" }, { label: "No" }],
            idempotencyKey: "push-fixture-01",
          }),
        }),
      );
    const one = await ask();
    expect(one.ok, await one.text()).toBe(true);
    expect((await ask()).ok).toBe(true);
    expect(requests.length).toBe(1);
    const req = requests[0]!;
    expect(req.url).toBe(endpoint);
    expect(req.method).toBe("POST");
    expect(req.redirect).toBe("error");
    expect(await req.text()).toBe("");
    expect(req.headers.get("TTL")).toBe(String(4 * 3600));
    expect(PUSH_TTL_SECONDS).toBe(14400);
    expect(JSON.stringify(Object.fromEntries(req.headers.entries()))).not.toContain("private-project-title");
    expect((await app.fetch(post({ ...b, enabled: false }))).ok).toBe(true);
    app.inbox!.create({
      agent: "Claude Code",
      title: "Later",
      question: "Open?",
      options: [{ label: "A" }, { label: "B" }],
    });
    expect(requests.length).toBe(1);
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
        new WebPush(
          {
            subject,
            path,
            now: () => now,
            send: async (req) => {
              headers.push(req.headers.get("Authorization")!);
              return new Response(null, { status });
            },
          },
          () => {},
        );
      const first = newManager();
      first.setSubscription(endpoint, true);
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
      const push = newManager();
      expect(push.publicKey).toBe(first.publicKey);
      await push.notify();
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
      await push.notify();
      expect(headers[1]).toBe(headers[0]);
      expect(push.active).toBe(true);
      now += 2000;
      status = 410;
      await push.notify();
      expect(headers[2]).not.toBe(headers[0]);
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
    push.setSubscription(endpoint, true);
    expect(app.events.pollerActive).toBe(true);
    // The adapter reports pending cards; the iPhone notifier compares their keys (#411 PR2 merge).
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
    await Bun.sleep(0);
    // An empty list between two successful snapshots is not a resolution.
    poll(new Map());
    poll(
      new Map([
        ["one", new Set(["2"])],
        ["two", new Set(["4"])],
      ]),
    );
    expect(n).toBe(1);
    expect(log.join(" ")).not.toContain(endpoint);
    push.setSubscription(endpoint, false);
    expect(app.events.pollerActive).toBe(false);
    expect(app.adapter.onPendingCards).toBeUndefined();
    push.dispose();
    app.events.closeAll();
  });

  test("a newly connected bot's first question notifies, an unread initial snapshot does not", async () => {
    let deliveries = 0;
    const push = new WebPush(
      {
        subject,
        path: null,
        send: async () => {
          deliveries++;
          return new Response(null, { status: 201 });
        },
      },
      () => {},
    );
    push.setSubscription(endpoint, true);
    push.observeOrca(new Map([["existing", null]]));
    const initial = new Map([["existing", new Set(["old"])]]);
    push.observeOrca(initial);
    expect(deliveries).toBe(0);
    const joined = new Map([...initial, ["new", new Set(["question"])] as const]);
    push.observeOrca(joined);
    push.observeOrca(joined);
    await Bun.sleep(0);
    expect(deliveries).toBe(1);
    push.dispose();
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
      app.webPush!.setSubscription(endpoint, true);
      expect(app.events.clientCount).toBe(0);
      // Complete the initial snapshot, then drive the actual adapter without timer dependence.
      await app.providerRegistry.fingerprint();
      inProgress = 3;
      await app.providerRegistry.fingerprint();
      fail = true;
      await app.providerRegistry.fingerprint();
      fail = false;
      await app.providerRegistry.fingerprint();
      expect(delivered).toBe(0);
      eventId = "new-question";
      await app.providerRegistry.fingerprint();
      await app.providerRegistry.fingerprint();
      expect(delivered).toBe(1);
      const reader = app.events.open()!.getReader();
      app.webPush!.setSubscription(endpoint, false);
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
    const poll = () => app.providerRegistry.fingerprint();
    try {
      await poll();
      expect(reads).toBe(0);
      app.webPush!.setSubscription(endpoint, true);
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

  test("worker displays fixed copy, focuses the current inbox or opens its origin", async () => {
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
