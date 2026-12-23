// #421 U7: Per-agent access token store, auth boundaries, /mcp forwarding, U5 health scoping,
// browser-only admin API guard, throttled lastUsedAt flush, and CLI recovery/doctor tests.

import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDoctor, runToken } from "../../src/cli";
import { AgentTokenStore, inspectAgentTokensStore, recoverAgentTokensLegacy } from "../../src/server/agent-tokens";
import { createApp, startServer } from "../../src/server/index";
import { buildAllowedHosts, buildMediaPolicy, CSRF_HEADER, TOKEN_DEPRECATED_HEADER } from "../../src/server/security";
import { AGENT_TOKEN_PREFIX, AGENT_TOKENS_MAX_BYTES } from "../../src/shared/agent-tokens";

const HOST = "127.0.0.1:4177";
const ORIGIN = `http://${HOST}`;
const CSRF_TOKEN = "u7-csrf-session-token-".padEnd(44, "c");
const LEGACY_TOKEN = "u7-legacy-shared-inbox-token-".padEnd(44, "l");

function makeTmpDir(prefix = "sd-u7-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    host: HOST,
    origin: ORIGIN,
    [CSRF_HEADER]: CSRF_TOKEN,
    ...extra,
  };
}

function makeApp(opts: {
  dir?: string;
  agentTokensPath?: string | null;
  now?: () => number;
  demoMode?: boolean;
  liveEnabled?: boolean;
  agentTokensEnv?: NodeJS.ProcessEnv;
  lastUsedFlushMs?: number;
} = {}) {
  const dir = opts.dir ?? makeTmpDir();
  return {
    dir,
    app: createApp({
      providers: "inbox",
      liveEnabled: opts.liveEnabled ?? true,
      demoMode: opts.demoMode ?? false,
      token: CSRF_TOKEN,
      inboxToken: LEGACY_TOKEN,
      inboxStorePath: null,
      historyStorePath: null,
      lexiconPath: null,
      railPrefsPath: null,
      questionGatePath: null,
      questionGateEnabled: false,
      notifySettingsPath: null,
      agentActivityPath: null,
      agentActivityNow: opts.now,
      agentTokensPath: opts.agentTokensPath !== undefined ? opts.agentTokensPath : join(dir, "agent-tokens.json"),
      agentTokensNow: opts.now,
      agentTokensLastUsedFlushMs: opts.lastUsedFlushMs ?? 60_000,
      agentTokensEnv: opts.agentTokensEnv ?? {},
      chatAttachmentsDir: null,
      allowedHosts: buildAllowedHosts(""),
      mediaPolicy: buildMediaPolicy({ roots: [dir] }),
      log: () => {},
    }),
  };
}

describe("AgentTokenStore persistence & integrity", () => {
  test("a restart tightens a loose store directory (0755 -> 0700) and keeps the tokens; a symlink is never followed", () => {
    const base = mkdtempSync(join(tmpdir(), "sd-u7-dirmode-"));
    try {
      const dir = join(base, "state");
      const path = join(dir, "agent-tokens.json");
      const issued = new AgentTokenStore({ path, env: {} }).create({ agent: "Forge" });
      const logs: string[] = [];
      const restart = (p = path) => new AgentTokenStore({ path: p, env: {}, log: (m) => logs.push(m) });

      chmodSync(dir, 0o755);
      expect(restart().verify(issued.token)?.agent).toBe("Forge");
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(logs).toEqual(["[agent-tokens] tightened store directory permissions to 0700"]);
      restart();
      expect(logs).toHaveLength(1);

      // Through a symlinked directory: closed, and the directory behind it stays as it was.
      chmodSync(dir, 0o755);
      symlinkSync(dir, join(base, "link"));
      expect(restart(join(base, "link", "agent-tokens.json")).corrupt).toBe(true);
      expect(statSync(dir).mode & 0o777).toBe(0o755);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a store directory whose permissions cannot be changed is logged and does not stop the start", () => {
    const base = mkdtempSync(join(tmpdir(), "sd-u7-dirmode-"));
    const chmod = spyOn(fs, "chmodSync");
    try {
      const path = join(base, "agent-tokens.json");
      const issued = new AgentTokenStore({ path, env: {} }).create({ agent: "Forge" });
      chmodSync(base, 0o755);
      chmod.mockImplementation(() => {
        throw new Error("EPERM");
      });
      const logs: string[] = [];
      const store = new AgentTokenStore({ path, env: {}, log: (m) => logs.push(m) });
      expect([store.corrupt, store.readOnly, store.verify(issued.token)?.agent]).toEqual([false, false, "Forge"]);
      expect(logs).toEqual(["[agent-tokens] could not tighten store directory permissions to 0700"]);
    } finally {
      chmod.mockRestore();
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("creates 0700 dir and 0600 file with hashes only (never plaintext), tightens 0644 -> 0600", () => {
    const tmp = makeTmpDir();
    try {
      const subDir = join(tmp, "secure-dir");
      const storePath = join(subDir, "agent-tokens.json");
      let now = 1_770_000_000_000;
      const store = new AgentTokenStore({ path: storePath, now: () => now, env: {} });
      const created = store.create({ agent: "Forge", label: "CI Runner" });

      expect(created.token.startsWith(AGENT_TOKEN_PREFIX)).toBe(true);
      expect(created.token.length).toBeGreaterThanOrEqual(48);
      expect(created.record.expiresAt).toBeNull();
      expect(created.record.maskedToken).toBe(`${created.token.slice(0, 10)}••••`);

      expect(statSync(subDir).mode & 0o777).toBe(0o700);
      expect(statSync(storePath).mode & 0o777).toBe(0o600);

      const rawDisk = readFileSync(storePath, "utf8");
      expect(rawDisk).not.toContain(created.token);
      expect(rawDisk).toContain(created.token.slice(0, 10));

      // Loosen permissions to 0644 and reload -> automatically tightened to 0600
      chmodSync(storePath, 0o644);
      expect(statSync(storePath).mode & 0o777).toBe(0o644);
      const reloaded = new AgentTokenStore({ path: storePath, now: () => now, env: {} });
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
      expect(reloaded.corrupt).toBe(false);
      expect(reloaded.readOnly).toBe(false);
      const match = reloaded.verify(created.token, now + 1000);
      expect(match?.agent).toBe("Forge");
      expect(match?.tokenId).toBe(created.record.id);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("refuses symlink, dangling symlink, and directory via direct lstatSync without touching target (fail-closed)", () => {
    const tmp = makeTmpDir();
    try {
      // 1. Live symlink
      const victim = join(tmp, "victim.txt");
      writeFileSync(victim, "keep-me-intact");
      const symPath = join(tmp, "agent-tokens.json");
      symlinkSync(victim, symPath);
      const s1 = new AgentTokenStore({ path: symPath, env: {} });
      expect(s1.readOnly).toBe(true);
      expect(s1.corrupt).toBe(true);
      expect(s1.isLegacySharedAllowed()).toBe(false);
      expect(readFileSync(victim, "utf8")).toBe("keep-me-intact");
      expect(lstatSync(symPath).isSymbolicLink()).toBe(true);
      expect(() => s1.create({ agent: "Forge" })).toThrow();

      // 2. Dangling symlink
      const danglingPath = join(tmp, "dangling.json");
      symlinkSync(join(tmp, "does-not-exist"), danglingPath);
      const s2 = new AgentTokenStore({ path: danglingPath, env: {} });
      expect(s2.readOnly).toBe(true);
      expect(s2.corrupt).toBe(true);
      expect(s2.isLegacySharedAllowed()).toBe(false);
      expect(lstatSync(danglingPath).isSymbolicLink()).toBe(true);

      // 3. Directory at target path
      const dirTarget = join(tmp, "as-dir.json");
      mkdirSync(dirTarget);
      const s3 = new AgentTokenStore({ path: dirTarget, env: {} });
      expect(s3.readOnly).toBe(true);
      expect(s3.corrupt).toBe(true);
      expect(s3.isLegacySharedAllowed()).toBe(false);
      expect(lstatSync(dirTarget).isDirectory()).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("corrupt JSON or oversized store moves file aside to .unreadable-<ts> and fails closed", () => {
    const tmp = makeTmpDir();
    try {
      const storePath = join(tmp, "agent-tokens.json");
      writeFileSync(storePath, "{not valid json", { mode: 0o600 });
      const store = new AgentTokenStore({ path: storePath, now: () => 1_770_000_123_000, env: {} });
      expect(store.corrupt).toBe(true);
      expect(store.readOnly).toBe(true);
      expect(store.isLegacySharedAllowed()).toBe(false);
      expect(existsSync(storePath)).toBe(false);
      const backups = readdirSync(tmp).filter((f) => f.startsWith("agent-tokens.json.unreadable-"));
      expect(backups.length).toBe(1);
      expect(readFileSync(join(tmp, backups[0]!), "utf8")).toBe("{not valid json");

      // Oversized file also fails closed
      const bigPath = join(tmp, "big-tokens.json");
      writeFileSync(bigPath, "x".repeat(AGENT_TOKENS_MAX_BYTES + 10), { mode: 0o600 });
      const bigStore = new AgentTokenStore({ path: bigPath, now: () => 1_770_000_200_000, env: {} });
      expect(bigStore.corrupt).toBe(true);
      expect(bigStore.readOnly).toBe(true);
      expect(bigStore.isLegacySharedAllowed()).toBe(false);

      // Emergency env override SWIPEDECK_ALLOW_LEGACY_TOKEN=1 allows legacy even when corrupt
      writeFileSync(storePath, "{corrupt again", { mode: 0o600 });
      const emergency = new AgentTokenStore({
        path: storePath,
        now: () => 1_770_000_300_000,
        env: { SWIPEDECK_ALLOW_LEGACY_TOKEN: "1" },
      });
      expect(emergency.corrupt).toBe(true);
      expect(emergency.isLegacySharedAllowed()).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("handles rotation grace period, deprecation header, immediate revocation, expiry, and throttled lastUsedAt flush", () => {
    const tmp = makeTmpDir();
    try {
      const storePath = join(tmp, "agent-tokens.json");
      let now = 1_770_000_000_000;
      const store = new AgentTokenStore({ path: storePath, now: () => now, lastUsedFlushMs: 60_000, env: {} });

      const { token: tok1, record: rec1 } = store.create({ agent: "Forge", expiresInDays: 30 });
      expect(rec1.expiresAt).toBe(now + 30 * 86_400_000);

      // Verify updates lastUsedAt in memory; throttled on disk until flush/dispose
      now += 5_000;
      const m1 = store.verify(tok1, now);
      expect(m1?.viaGracePeriod).toBe(false);
      expect(store.list(now)[0]?.lastUsedAt).toBe(now);

      // Rotate with 24h grace -> both old (grace) and new (primary) verify
      now += 1_000;
      const { token: tok2, record: rotRec } = store.rotate(rec1.id, { graceHours: 24 });
      expect(tok2).not.toBe(tok1);
      expect(rotRec.status).toBe("grace");
      expect(rotRec.graceUntil).toBe(now + 24 * 3_600_000);

      const graceMatch = store.verify(tok1, now + 10_000);
      expect(graceMatch?.viaGracePeriod).toBe(true);
      const newMatch = store.verify(tok2, now + 10_000);
      expect(newMatch?.viaGracePeriod).toBe(false);

      // Past grace window -> old token rejected, new token still valid
      const afterGrace = now + 24 * 3_600_000 + 1;
      expect(store.verify(tok1, afterGrace)).toBeNull();
      expect(store.verify(tok2, afterGrace)?.viaGracePeriod).toBe(false);

      // Rotate again with 24h grace, then revoke -> BOTH current and grace immediately invalid
      now += 10_000;
      const { token: tok3 } = store.rotate(rec1.id, { graceHours: 24 });
      expect(store.verify(tok2, now + 100)?.viaGracePeriod).toBe(true);
      const rev = store.revoke(rec1.id);
      expect(rev.status).toBe("revoked");
      expect(rev.graceUntil).toBeNull();
      expect(store.verify(tok2, now + 200)).toBeNull();
      expect(store.verify(tok3, now + 200)).toBeNull();

      // Cannot rotate a revoked token
      expect(() => store.rotate(rec1.id, { graceHours: 1 })).toThrow();

      // Delete works after revoke; refused on active tokens
      const { record: activeRec } = store.create({ agent: "Atlas", expiresInDays: 1 });
      expect(() => store.delete(activeRec.id)).toThrow();
      store.delete(rec1.id);
      expect(store.list(now).some((t) => t.id === rec1.id)).toBe(false);

      // Expiry check
      const afterExpiry = now + 2 * 86_400_000;
      expect(store.list(afterExpiry).find((t) => t.id === activeRec.id)?.status).toBe("expired");

      // Throttled flush on dispose persists lastUsedAt
      const { token: atlasTok } = store.rotate(activeRec.id, { graceHours: 0 });
      now += 500;
      expect(store.verify(atlasTok, now)?.agent).toBe("Atlas");
      store.dispose();
      const reloaded = new AgentTokenStore({ path: storePath, now: () => now, env: {} });
      expect(reloaded.list(now).find((t) => t.id === activeRec.id)?.lastUsedAt).toBe(now);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Per-agent HTTP Inbox, U5 health, attachments & /mcp isolation", () => {
  test("strictly isolates asks, wait, delete, chat, attachments, lexicon, clarify, and U5 health per agent", async () => {
    let now = 1_770_100_000_000;
    const { dir, app } = makeApp({ now: () => now });
    try {
      const forge = app.agentTokens.create({ agent: "Forge" });
      const atlas = app.agentTokens.create({ agent: "Atlas" });
      const clarifier = app.agentTokens.create({ agent: "AuditBot", scopes: ["asks", "clarify", "health"] });

      // 1. Forge creates an ask omitting agent -> defaults to "Forge"
      const createForge = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/asks`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${forge.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            title: "Forge deployment",
            question: "Ship build?",
            options: [{ label: "Ship" }, { label: "Wait" }],
          }),
        }),
      );
      expect(createForge.status).toBe(201);
      const forgeAsk = ((await createForge.json()) as any).ask;
      expect(forgeAsk.agent).toBe("Forge");

      // 2. Forge tries to impersonate Atlas on POST /api/inbox/asks -> 403 agent_mismatch
      const spoofCreate = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/asks`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${forge.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            agent: "Atlas",
            title: "Spoofed",
            question: "Allow?",
            options: [{ label: "Yes" }, { label: "No" }],
          }),
        }),
      );
      expect(spoofCreate.status).toBe(403);
      expect(((await spoofCreate.json()) as any).code).toBe("agent_mismatch");

      // 3. Atlas creates its own ask
      const createAtlas = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/asks`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${atlas.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            agent: "Atlas",
            title: "Atlas secret plan",
            question: "Approve Atlas?",
            options: [{ label: "Approve" }, { label: "Reject" }],
          }),
        }),
      );
      expect(createAtlas.status).toBe(201);
      const atlasAsk = ((await createAtlas.json()) as any).ask;

      // 4. GET /api/inbox/asks with Forge token returns ONLY Forge's ask (never Atlas's)
      const listForge = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/asks?status=all`, {
          headers: { host: HOST, authorization: `Bearer ${forge.token}` },
        }),
      );
      expect(listForge.status).toBe(200);
      const listForgeJson = (await listForge.json()) as any;
      expect(listForgeJson.asks.map((a: any) => a.id)).toEqual([forgeAsk.id]);

      // ?agent=Atlas with Forge token -> 403 agent_mismatch
      const listCross = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/asks?status=all&agent=Atlas`, {
          headers: { host: HOST, authorization: `Bearer ${forge.token}` },
        }),
      );
      expect(listCross.status).toBe(403);
      expect(((await listCross.json()) as any).code).toBe("agent_mismatch");

      // 5. GET /:id, GET /:id/wait, DELETE /:id on Atlas's ask using Forge's token -> all 403 agent_mismatch
      for (const [method, path] of [
        ["GET", `/api/inbox/asks/${atlasAsk.id}`],
        ["GET", `/api/inbox/asks/${atlasAsk.id}/wait?timeoutMs=100`],
        ["DELETE", `/api/inbox/asks/${atlasAsk.id}`],
      ] as const) {
        const res = await app.fetch(
          new Request(`${ORIGIN}${path}`, {
            method,
            headers: { host: HOST, authorization: `Bearer ${forge.token}` },
          }),
        );
        expect(res.status).toBe(403);
        const body = (await res.json()) as any;
        expect(body.code).toBe("agent_mismatch");
        expect(JSON.stringify(body)).not.toContain("Atlas secret plan");
      }

      // 6. POST /api/inbox/chat rejects cross-agent impersonation and cross-agent askId
      const chatSpoof = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/chat`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${forge.token}`, "content-type": "application/json" },
          body: JSON.stringify({ action: "poll", agent: "Atlas", channelId: "channel-0001" }),
        }),
      );
      expect(chatSpoof.status).toBe(403);
      expect(((await chatSpoof.json()) as any).code).toBe("agent_mismatch");

      const chatCrossAsk = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/chat`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${forge.token}`, "content-type": "application/json" },
          body: JSON.stringify({ action: "poll", channelId: "channel-0001", askId: atlasAsk.id }),
        }),
      );
      expect(chatCrossAsk.status).toBe(403);
      expect(((await chatCrossAsk.json()) as any).code).toBe("agent_mismatch");

      // Valid Forge chat poll without explicit agent binds to Forge
      const chatOk = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/chat`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${forge.token}`, "content-type": "application/json" },
          body: JSON.stringify({ action: "poll", channelId: "channel-0001" }),
        }),
      );
      expect(chatOk.status).toBe(200);

      // 7. Attachment isolation: Forge uploads attachment -> Forge can GET, Atlas gets 403 agent_mismatch
      const form = new FormData();
      form.set("file", new File(["hello from forge"], "note.txt", { type: "text/plain" }));
      const upRes = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/attachment`, {
          method: "POST",
          headers: { host: HOST, authorization: `Bearer ${forge.token}` },
          body: form,
        }),
      );
      expect(upRes.status).toBe(201);
      const attId = ((await upRes.json()) as any).attachment.id as string;

      const attOwn = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/attachments/${attId}`, {
          headers: { host: HOST, authorization: `Bearer ${forge.token}` },
        }),
      );
      expect(attOwn.status).toBe(200);

      const attOther = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/attachments/${attId}`, {
          headers: { host: HOST, authorization: `Bearer ${atlas.token}` },
        }),
      );
      expect(attOther.status).toBe(403);
      expect(((await attOther.json()) as any).code).toBe("agent_mismatch");

      // 8. Scope enforcement: clarify-events rejected for default token, allowed for clarifier token
      const clarifyDenied = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/clarify-events`, {
          headers: { host: HOST, authorization: `Bearer ${forge.token}` },
        }),
      );
      expect(clarifyDenied.status).toBe(403);
      expect(((await clarifyDenied.json()) as any).code).toBe("insufficient_scope");

      const clarifyAllowed = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/clarify-events`, {
          headers: { host: HOST, authorization: `Bearer ${clarifier.token}` },
        }),
      );
      expect(clarifyAllowed.status).toBe(200);

      // 9. U5 GET /api/inbox/health scoping: Forge sees ONLY Forge (inboxPending=1), NEVER Atlas!
      const healthForge = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/health`, {
          headers: { host: HOST, authorization: `Bearer ${forge.token}` },
        }),
      );
      expect(healthForge.status).toBe(200);
      const hf = (await healthForge.json()) as any;
      expect(hf.authenticatedAgent).toBe("Forge");
      expect(hf.inboxPending).toBe(1);
      expect(hf.agents.map((a: any) => a.agent)).toEqual(["Forge"]);
      expect(JSON.stringify(hf)).not.toContain("Atlas");

      // Legacy shared token still sees both agents and combined pendingCount=2
      const healthLegacy = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/health`, {
          headers: { host: HOST, authorization: `Bearer ${LEGACY_TOKEN}` },
        }),
      );
      expect(healthLegacy.status).toBe(200);
      const hl = (await healthLegacy.json()) as any;
      expect(hl.inboxPending).toBe(2);
      expect(hl.agents.map((a: any) => a.agent).sort()).toEqual(["Atlas", "Forge"]);
      expect(hl.authenticatedAgent).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("forwards per-agent Authorization header through /mcp (no legacy token escalation) and sets grace header", async () => {
    let now = 1_770_200_000_000;
    const { dir, app } = makeApp({ now: () => now });
    try {
      const forge = app.agentTokens.create({ agent: "Forge" });
      const atlas = app.agentTokens.create({ agent: "Atlas" });

      // Disable legacy shared token completely to prove /mcp works purely with per-agent tokens!
      app.agentTokens.updatePolicy({ allowLegacyShared: false });

      // Atlas creates an ask and owner answers it
      const atlasCreated = app.inbox!.create({
        agent: "Atlas",
        title: "Atlas confidential decision",
        question: "Pick Atlas plan",
        options: [{ label: "Secret Plan A" }, { label: "Secret Plan B" }],
      });
      app.inbox!.decide(
        {
          cardId: atlasCreated.ask.cardId,
          botName: "Atlas",
          itemNumber: atlasCreated.ask.itemNumber,
          mode: "live",
          confirmLive: true,
          direction: "right",
        },
      );

      // Forge calls MCP ask_owner without specifying `agent` -> defaults to Forge
      const mcpAsk = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            host: HOST,
            authorization: `Bearer ${forge.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "ask_owner",
              arguments: {
                title: "Forge MCP ask",
                question: "Proceed?",
                options: [{ label: "Go" }, { label: "Hold" }],
                wait: false,
              },
            },
          }),
        }),
      );
      expect(mcpAsk.status).toBe(200);
      const mcpAskJson = (await mcpAsk.json()) as any;
      expect(mcpAskJson.result.isError).not.toBe(true);
      const forgeAskId = mcpAskJson.result.structuredContent.askId as string;
      expect(app.inbox!.get(forgeAskId)?.agent).toBe("Forge");

      // Forge calls MCP list_asks -> sees ONLY Forge's ask, NEVER Atlas's!
      const mcpList = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            host: HOST,
            authorization: `Bearer ${forge.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "list_asks", arguments: { status: "all" } },
          }),
        }),
      );
      expect(mcpList.status).toBe(200);
      const mcpListJson = (await mcpList.json()) as any;
      expect(JSON.stringify(mcpListJson)).not.toContain("Atlas confidential decision");
      expect(JSON.stringify(mcpListJson)).not.toContain("Secret Plan A");
      expect(mcpListJson.result.structuredContent.asks.map((a: any) => a.askId)).toEqual([forgeAskId]);

      // Forge calls MCP get_answer on Atlas's askId -> rejected (cannot read Atlas's answer!)
      const mcpCrossRead = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            host: HOST,
            authorization: `Bearer ${forge.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "get_answer", arguments: { askId: atlasCreated.ask.id, waitSeconds: 0 } },
          }),
        }),
      );
      expect(mcpCrossRead.status).toBe(200);
      const crossJson = (await mcpCrossRead.json()) as any;
      expect(crossJson.result.isError).toBe(true);
      expect(JSON.stringify(crossJson)).not.toContain("Secret Plan A");

      // Rotate Forge token with 24h grace -> calling /mcp with OLD token succeeds with X-SwipeDeck-Token-Deprecated: grace
      const rotated = app.agentTokens.rotate(forge.record.id, { graceHours: 24 });
      const mcpGrace = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            host: HOST,
            authorization: `Bearer ${forge.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 4,
            method: "tools/call",
            params: { name: "list_asks", arguments: { status: "all" } },
          }),
        }),
      );
      expect(mcpGrace.status).toBe(200);
      expect(mcpGrace.headers.get(TOKEN_DEPRECATED_HEADER)).toBe("grace");

      // New token does NOT carry the deprecation header
      const mcpNew = await app.fetch(
        new Request(`${ORIGIN}/mcp`, {
          method: "POST",
          headers: {
            host: HOST,
            authorization: `Bearer ${rotated.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 5,
            method: "tools/call",
            params: { name: "list_asks", arguments: { status: "all" } },
          }),
        }),
      );
      expect(mcpNew.status).toBe(200);
      expect(mcpNew.headers.get(TOKEN_DEPRECATED_HEADER)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Browser-only admin API (/api/agent-tokens*) & guardBrowserAdminRequest", () => {
  test("rejects Authorization header on every method (403 forbidden_auth), enforces CSRF/Origin/demoMode, and never leaks hashes", async () => {
    const { dir, app } = makeApp();
    try {
      // 1. Authorization header rejected immediately across GET/POST/PUT/DELETE even when CSRF + Origin are valid
      for (const [method, path, body] of [
        ["GET", "/api/agent-tokens", undefined],
        ["POST", "/api/agent-tokens", JSON.stringify({ agent: "Forge" })],
        ["PUT", "/api/agent-tokens/policy", JSON.stringify({ allowLegacyShared: false })],
        ["DELETE", "/api/agent-tokens/tok_0123456789abcdef", undefined],
      ] as const) {
        const res = await app.fetch(
          new Request(`${ORIGIN}${path}`, {
            method,
            headers: browserHeaders({
              authorization: `Bearer ${LEGACY_TOKEN}`,
              ...(body ? { "content-type": "application/json" } : {}),
            }),
            ...(body ? { body } : {}),
          }),
        );
        expect(res.status).toBe(403);
        expect(((await res.json()) as any).code).toBe("forbidden_auth");
      }

      // 2. Missing CSRF -> 403 csrf
      const noCsrf = await app.fetch(
        new Request(`${ORIGIN}/api/agent-tokens`, { headers: { host: HOST, origin: ORIGIN } }),
      );
      expect(noCsrf.status).toBe(403);
      expect(((await noCsrf.json()) as any).code).toBe("csrf");

      // 3. Missing both Origin and Sec-Fetch-Site -> 403 bad_origin
      const noOrigin = await app.fetch(
        new Request(`${ORIGIN}/api/agent-tokens`, { headers: { host: HOST, [CSRF_HEADER]: CSRF_TOKEN } }),
      );
      expect(noOrigin.status).toBe(403);
      expect(((await noOrigin.json()) as any).code).toBe("bad_origin");

      // 4. Cross-origin -> 403 bad_origin
      const evilOrigin = await app.fetch(
        new Request(`${ORIGIN}/api/agent-tokens`, {
          headers: { host: HOST, origin: "https://evil.example", [CSRF_HEADER]: CSRF_TOKEN },
        }),
      );
      expect(evilOrigin.status).toBe(403);
      expect(((await evilOrigin.json()) as any).code).toBe("bad_origin");

      // 5. Valid browser CRUD + Cache-Control: no-store + zero hash/plaintext in list
      const createRes = await app.fetch(
        new Request(`${ORIGIN}/api/agent-tokens`, {
          method: "POST",
          headers: browserHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ agent: "Forge", label: "Primary" }),
        }),
      );
      expect(createRes.status).toBe(201);
      expect(createRes.headers.get("cache-control")).toBe("no-store");
      const created = (await createRes.json()) as any;
      expect(created.token.startsWith(AGENT_TOKEN_PREFIX)).toBe(true);

      const listRes = await app.fetch(
        new Request(`${ORIGIN}/api/agent-tokens`, {
          headers: browserHeaders({ "sec-fetch-site": "same-origin" }),
        }),
      );
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get("cache-control")).toBe("no-store");
      const listRaw = await listRes.text();
      expect(listRaw).not.toContain(created.token);
      expect(listRaw).not.toContain("tokenHash");
      expect(listRaw).not.toContain("previousHash");

      // 6. Toggle allowLegacyShared: false -> legacy token immediately gets 401, per-agent token still gets 200
      const polRes = await app.fetch(
        new Request(`${ORIGIN}/api/agent-tokens/policy`, {
          method: "PUT",
          headers: browserHeaders({ "content-type": "application/json" }),
          body: JSON.stringify({ allowLegacyShared: false }),
        }),
      );
      expect(polRes.status).toBe(200);
      expect(((await polRes.json()) as any).policy.allowLegacyShared).toBe(false);

      const legacyBlocked = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/health`, {
          headers: { host: HOST, authorization: `Bearer ${LEGACY_TOKEN}` },
        }),
      );
      expect(legacyBlocked.status).toBe(401);

      const agentStillOk = await app.fetch(
        new Request(`${ORIGIN}/api/inbox/health`, {
          headers: { host: HOST, authorization: `Bearer ${created.token}` },
        }),
      );
      expect(agentStillOk.status).toBe(200);

      // 7. Demo mode refuses /api/agent-tokens with 403 live_disabled
      const demo = makeApp({ demoMode: true });
      try {
        const demoRes = await demo.app.fetch(
          new Request(`${ORIGIN}/api/agent-tokens`, { headers: browserHeaders() }),
        );
        expect(demoRes.status).toBe(403);
        expect(((await demoRes.json()) as any).code).toBe("live_disabled");
      } finally {
        rmSync(demo.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Server shutdown flush & CLI recovery / doctor", () => {
  test("startServer stop() flushes throttled lastUsedAt to disk", async () => {
    const tmp = makeTmpDir();
    try {
      const storePath = join(tmp, "agent-tokens.json");
      let now = 1_770_300_000_000;
      const { app, server } = startServer({
        host: "127.0.0.1",
        port: 0,
        providers: "inbox",
        liveEnabled: true,
        demoMode: false,
        inboxToken: LEGACY_TOKEN,
        inboxStorePath: null,
        historyStorePath: null,
        lexiconPath: null,
        railPrefsPath: null,
        questionGatePath: null,
        notifySettingsPath: null,
        agentActivityPath: null,
        agentTokensPath: storePath,
        agentTokensNow: () => now,
        agentTokensLastUsedFlushMs: 60_000,
        agentTokensEnv: {},
        allowedHosts: buildAllowedHosts(""),
        mediaPolicy: buildMediaPolicy({ roots: [tmp] }),
        log: () => {},
      });
      const created = app.agentTokens.create({ agent: "Forge" });
      now += 15_000;
      const res = await fetch(`${server.url.origin}/api/inbox/health`, {
        headers: { authorization: `Bearer ${created.token}` },
      });
      expect(res.status).toBe(200);
      await server.stop(true);

      const reloaded = new AgentTokenStore({ path: storePath, now: () => now, env: {} });
      expect(reloaded.list(now)[0]?.lastUsedAt).toBe(now);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("CLI `token recovery --enable-legacy` and `doctor` work safely without exposing secrets or hashes", async () => {
    const tmp = makeTmpDir();
    try {
      const env: NodeJS.ProcessEnv = { SWIPEDECK_DATA_DIR: tmp, SWIPEDECK_HOST: "127.0.0.1", SWIPEDECK_PORT: "1" };
      const storePath = join(tmp, "agent-tokens.json");
      const store = new AgentTokenStore({ path: storePath, env });
      const created = store.create({ agent: "Forge" });
      store.updatePolicy({ allowLegacyShared: false });

      // Recovery without --enable-legacy fails with exit code 2
      const errLines: string[] = [];
      expect(runToken({}, () => {}, env, (l) => errLines.push(l), ["recovery"])).toBe(2);

      // Recovery on valid store re-enables allowLegacyShared while preserving existing token record
      const outLines: string[] = [];
      expect(runToken({ "enable-legacy": true }, (l) => outLines.push(l), env, (l) => errLines.push(l), ["recovery"])).toBe(0);
      const output = outLines.join("\n");
      expect(output).toContain("allowLegacyShared=true");
      expect(output).not.toContain(created.token);
      expect(output).not.toContain(created.record.tokenPrefix);

      const afterValid = new AgentTokenStore({ path: storePath, env });
      expect(afterValid.isLegacySharedAllowed()).toBe(true);
      expect(afterValid.list().length).toBe(1);

      // Doctor reports agent-tokens.json status without leaking token or hash
      const docLines: string[] = [];
      await runDoctor((l) => docLines.push(l), {
        env,
        fetch: (async () => {
          throw new Error("offline");
        }) as unknown as typeof fetch,
      });
      const docOut = docLines.join("\n");
      expect(docOut).toContain("Agent tokens");
      expect(docOut).toContain("1 active / 1 total");
      expect(docOut).toContain("legacy=on");
      expect(docOut).not.toContain(created.token);

      // Recovery on corrupt store backs up unreadable file and writes clean 0600 store
      writeFileSync(storePath, "{broken", { mode: 0o600 });
      const recRes = recoverAgentTokensLegacy(env, 1_770_400_000_000);
      expect(recRes.action).toBe("recovered_corrupt");
      expect(recRes.backupPath).toBeTruthy();
      expect(existsSync(recRes.backupPath!)).toBe(true);
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
      expect(inspectAgentTokensStore(env).allowLegacyShared).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
