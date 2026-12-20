import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  mergeBotWorkers,
  normalizeWorkers,
  PROPOSAL_B_SATELLITE_DOTS,
  resolveBotMotion,
  sanitizeWorkerLabel,
} from "../../src/shared/rail-motion";
import { getLocale, setLocale } from "../../src/client/i18n";
import { railWorkerStatus } from "../../src/client/rail";
import { composeBotActivity, isWorkingState, parseWorktreePsActivity } from "../../src/server/rail-motion";
import { OrcaAdapter, type Runner } from "../../src/server/orca-adapter";
import { mergeBots } from "../../src/server/inbox";
import { SANDBOX_BOTS } from "../../src/server/sandbox-deck";
import type { BotStatus } from "../../src/shared/types";

const ROOT = resolve(import.meta.dir, "../..");
const ok = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ id: "t", ok: true, result }), stderr: "" });
const register = () => null;

describe("Item #374: shared Proposal B rail-motion classifier", () => {
  test("classifies all 4 orthogonal states accurately", () => {
    expect(PROPOSAL_B_SATELLITE_DOTS).toBe(2);

    const selfOnly = resolveBotMotion({ paused: false, inProgress: 1, selfWorking: true, workerCount: 0, workers: [] });
    expect(selfOnly).toEqual({ kind: "self", selfWorking: true, workerCount: 0, workers: [], working: true });

    const workerOnly = resolveBotMotion({
      paused: false,
      inProgress: 2,
      selfWorking: false,
      workerCount: 2,
      workers: [
        { label: "CI check", itemNumber: 42, state: "working" },
        { label: "Docs build", itemNumber: 43, state: "working" },
      ],
    });
    expect(workerOnly.kind).toBe("worker");
    expect(workerOnly.selfWorking).toBe(false);
    expect(workerOnly.workerCount).toBe(2);
    expect(workerOnly.working).toBe(true);
    expect(workerOnly.workers).toHaveLength(2);

    const both = resolveBotMotion({
      paused: false,
      inProgress: 3,
      selfWorking: true,
      workerCount: 2,
      workers: [{ label: "Release notes", itemNumber: 94, state: "working" }],
    });
    expect(both.kind).toBe("both");
    expect(both.selfWorking).toBe(true);
    expect(both.workerCount).toBe(2);
    expect(both.working).toBe(true);

    const idle = resolveBotMotion({ paused: false, inProgress: 0, selfWorking: false, workerCount: 0, workers: [] });
    expect(idle).toEqual({ kind: "idle", selfWorking: false, workerCount: 0, workers: [], working: false });
  });

  test("paused / null / undefined / abnormal values fall back safely to idle or normalized counts", () => {
    expect(resolveBotMotion(null).kind).toBe("idle");
    expect(resolveBotMotion(undefined).kind).toBe("idle");
    expect(
      resolveBotMotion({
        paused: true,
        inProgress: 5,
        selfWorking: true,
        workerCount: 3,
        workers: [{ label: "Should be hidden" }],
      }),
    ).toEqual({ kind: "idle", selfWorking: false, workerCount: 0, workers: [], working: false });

    const weird = resolveBotMotion({
      paused: false,
      inProgress: Number.NaN,
      selfWorking: false,
      workerCount: -4,
      workers: [
        { label: "Alpha", itemNumber: 10 },
        { label: "alpha", itemNumber: 10 }, // duplicate (case-insensitive)
        { label: "   ", itemNumber: -1 as unknown as number }, // empty + bad itemNumber
      ],
    });
    expect(weird.kind).toBe("worker");
    expect(weird.workerCount).toBe(1);
    expect(weird.workers).toEqual([{ label: "Alpha", itemNumber: 10 }]);
  });

  test("preserves backward compatibility for legacy inProgress-only payloads", () => {
    const legacyActive = resolveBotMotion({ paused: false, inProgress: 2 });
    expect(legacyActive).toEqual({ kind: "self", selfWorking: true, workerCount: 0, workers: [], working: true });

    const legacyIdle = resolveBotMotion({ paused: false, inProgress: 0 });
    expect(legacyIdle.kind).toBe("idle");

    // Explicit modern server saying bot is truly idle overrides stale item count.
    const explicitIdle = resolveBotMotion({ paused: false, inProgress: 2, selfWorking: false, workerCount: 0, workers: [] });
    expect(explicitIdle.kind).toBe("idle");
  });

  test("sanitizes local filesystem paths, secrets, pairing links, and control chars", () => {
    expect(sanitizeWorkerLabel("Build /Users/alice/dev/secret-repo/app.ts ok")).toBe("Build ok");
    expect(sanitizeWorkerLabel("Check ~/private/keys/id_rsa and C:\\Users\\bob\\secret.txt")).toBe("Check and");
    expect(sanitizeWorkerLabel("Auth Bearer eyJhbGciOiJIUzI1NiJ9.payload token=abc12345 sk-secretkey12345678 done")).toBe("Auth done");
    expect(sanitizeWorkerLabel("Connect orca://pair?code=secret-pair-code-123 now")).toBe("Connect now");
    expect(sanitizeWorkerLabel("/Users/alice/only-path/file.ts")).toBe("");
    expect(sanitizeWorkerLabel("Line1\n\tLine2\x00OK")).toBe("Line1 Line2 OK");
    expect(normalizeWorkers([{ label: "/Users/alice/secret.ts", itemNumber: 77 }])).toEqual([
      { label: "#77", itemNumber: 77 },
    ]);
  });

  test("mergeBotWorkers deduplicates across providers without dropping unique entries", () => {
    const merged = mergeBotWorkers(
      [{ label: "Lint pass", itemNumber: 12, state: "working" }],
      [
        { label: "lint pass", itemNumber: 12, state: "working" },
        { label: "Bundle check", itemNumber: 13, state: "working" },
      ],
    );
    expect(merged).toEqual([
      { label: "Lint pass", itemNumber: 12, state: "working" },
      { label: "Bundle check", itemNumber: 13, state: "working" },
    ]);
  });
});

describe("Item #374: server-side Orca activity parsing and composition", () => {
  test("isWorkingState recognizes only active states, not done/completed/active tab", () => {
    expect(isWorkingState("working")).toBe(true);
    expect(isWorkingState("RUNNING")).toBe(true);
    expect(isWorkingState("in_progress")).toBe(true);
    expect(isWorkingState("done")).toBe(false);
    expect(isWorkingState("completed")).toBe(false);
    expect(isWorkingState("stopped")).toBe(false);
    expect(isWorkingState("failed")).toBe(false);
    expect(isWorkingState("active")).toBe(false);
    expect(isWorkingState("inactive")).toBe(false);
  });

  test("parses worktree ps and merges bot work list without double counting or leaking paths", () => {
    const psRows = [
      // BotA: home working (self) + 1 non-home working worktree + 1 archived worktree (ignored)
      {
        worktreeId: "wt-home-a",
        displayName: "BotA",
        bot: "BotA",
        botHome: true,
        isArchived: false,
        status: "working",
        agents: [{ orcaSessionId: "s-home-a", state: "working", mainAgent: { state: "working" } }],
      },
      {
        worktreeId: "wt-a-1",
        displayName: "feat-rail-motion",
        branch: "feat/rail-motion",
        bot: "BotA",
        botHome: false,
        isArchived: false,
        status: "working",
        linkedItems: [{ number: 374, title: "Rail motion Proposal B" }],
        agents: [
          {
            orcaSessionId: "s-w-a1",
            state: "working",
            taskTitle: "Build /Users/someone/repo/src/client.ts #374 Proposal B",
          },
        ],
      },
      {
        worktreeId: "wt-a-archived",
        displayName: "old-branch",
        bot: "BotA",
        botHome: false,
        isArchived: true,
        status: "working",
        agents: [{ orcaSessionId: "s-w-arch", state: "working", taskTitle: "Archived task" }],
      },
      // BotB: home idle + 2 non-home working worktrees (worker-only!)
      {
        worktreeId: "wt-home-b",
        displayName: "BotB",
        bot: "BotB",
        botHome: true,
        isArchived: false,
        status: "inactive",
        agents: [{ orcaSessionId: "s-home-b", state: "done" }],
      },
      {
        worktreeId: "wt-b-1",
        displayName: "qa-contrast",
        bot: "BotB",
        botHome: false,
        isArchived: false,
        status: "working",
        agents: [{ orcaSessionId: "s-w-b1", state: "working", taskTitle: "Contrast audit #104" }],
      },
      {
        worktreeId: "wt-b-2",
        displayName: "qa-layout",
        bot: "BotB",
        botHome: false,
        isArchived: false,
        status: "working",
        agents: [{ orcaSessionId: "s-w-b2", state: "working", taskTitle: "Layout check #105" }],
      },
      // BotC: home working, no workers (self-only!)
      {
        worktreeId: "wt-home-c",
        displayName: "BotC",
        bot: "BotC",
        botHome: true,
        isArchived: false,
        status: "working",
        agents: [{ orcaSessionId: "s-home-c", state: "working" }],
      },
      // BotD: home active tab only (NOT working), finished non-home worktree
      {
        worktreeId: "wt-home-d",
        displayName: "BotD",
        bot: "BotD",
        botHome: true,
        isArchived: false,
        status: "active",
        sidebarStatus: "active",
        agents: [{ orcaSessionId: "s-home-d", state: "done" }],
      },
    ];

    const psMap = parseWorktreePsActivity(psRows);
    const botAWorkList = [
      // Duplicate of wt-a-1 (matches workspace === displayName "feat-rail-motion")
      { id: "w-1", title: "Rail motion #374 Proposal B", state: "working", workspace: "feat-rail-motion", dispatchId: "d-1" },
      // Extra worker with workspace: null (should be counted once!)
      { id: "w-2", title: "Verify token=secret999999 build", state: "working", workspace: null, dispatchId: "d-2" },
      // Completed worker (ignored!)
      { id: "w-3", title: "Old completed task", state: "completed", workspace: "old-ws", dispatchId: "d-3" },
    ];

    const actA = composeBotActivity(psMap.get("BotA"), botAWorkList);
    expect(actA.selfWorking).toBe(true);
    expect(actA.workerCount).toBe(2);
    expect(actA.workers.map((w) => w.label)).toEqual(["Build #374 Proposal B", "Verify build"]);
    expect(actA.workers[0]!.itemNumber).toBe(374);
    expect(JSON.stringify(actA)).not.toContain("/Users/");
    expect(JSON.stringify(actA)).not.toContain("secret999999");

    const actB = composeBotActivity(psMap.get("BotB"), []);
    expect(actB.selfWorking).toBe(false);
    expect(actB.workerCount).toBe(2);
    expect(actB.workers.map((w) => w.itemNumber)).toEqual([104, 105]);

    const actC = composeBotActivity(psMap.get("BotC"), []);
    expect(actC.selfWorking).toBe(true);
    expect(actC.workerCount).toBe(0);
    expect(actC.workers).toEqual([]);

    const actD = composeBotActivity(psMap.get("BotD"), []);
    expect(actD).toEqual({ selfWorking: false, workerCount: 0, workers: [] });

    // Paused bot always resets to idle.
    expect(composeBotActivity(psMap.get("BotA"), botAWorkList, true)).toEqual({
      selfWorking: false,
      workerCount: 0,
      workers: [],
    });
  });

  test("OrcaAdapter.fetchQueue separates selfWorking & workers, keeps inProgress, and invalidates fingerprint", async () => {
    let phase: "idle" | "self" | "both" | "worker" = "idle";
    const runner: Runner = async (args) => {
      const cmd = args.filter((a) => !a.startsWith("--")).slice(0, 3).join(" ");
      if (cmd === "bot list") {
        return ok({
          bots: [
            { id: "1", name: "Forge", paused: false, chats: { count: 2 } },
            { id: "2", name: "Watcher", paused: false, chats: { count: 1 } },
          ],
        });
      }
      if (cmd === "bot item list") {
        const bot = args[args.indexOf("--bot") + 1];
        // Keep counts.in_progress fixed at 0 to prove fingerprint reacts to self/worker transitions alone.
        return ok({ items: [], counts: { needs_you: 0, in_progress: bot === "Forge" ? 1 : 0 } });
      }
      if (args[0] === "worktree" && args[1] === "ps") {
        const worktrees: unknown[] = [
          {
            worktreeId: "wt-forge-home",
            displayName: "Forge",
            bot: "Forge",
            botHome: true,
            isArchived: false,
            agents: [{ orcaSessionId: "s-f", state: phase === "self" || phase === "both" ? "working" : "done" }],
          },
        ];
        if (phase === "both" || phase === "worker") {
          worktrees.push({
            worktreeId: "wt-forge-w1",
            displayName: "worker-e2e",
            bot: "Forge",
            botHome: false,
            isArchived: false,
            agents: [{ orcaSessionId: "s-fw1", state: "working", taskTitle: "Run E2E suite #374" }],
          });
        }
        return ok({ worktrees });
      }
      if (args[0] === "bot" && args[1] === "work" && args[2] === "list") {
        const bot = args[args.indexOf("--bot") + 1];
        if (bot === "Forge" && (phase === "both" || phase === "worker")) {
          return ok({
            items: [
              { id: "id-1", title: "Run E2E suite #374", state: "working", workspace: "worker-e2e" },
              { id: "id-2", title: "Capture @2x shots", state: "working", workspace: null },
            ],
          });
        }
        return ok({ items: [] });
      }
      return { code: 2, stdout: "", stderr: "unknown" };
    };

    const adapter = new OrcaAdapter(runner, register);

    const fpIdle = await adapter.fingerprint();
    let q = await adapter.fetchQueue();
    expect(q.errors).toEqual([]);
    let forge = q.bots.find((b) => b.name === "Forge")!;
    expect(forge.inProgress).toBe(1); // backward-compatible field untouched
    expect(forge.selfWorking).toBe(false);
    expect(forge.workerCount).toBe(0);
    expect(forge.workers).toEqual([]);

    phase = "self";
    const fpSelf = await adapter.fingerprint();
    expect(fpSelf).not.toBe(fpIdle);
    q = await adapter.fetchQueue();
    forge = q.bots.find((b) => b.name === "Forge")!;
    expect(resolveBotMotion(forge).kind).toBe("self");
    expect(forge.led).toBe("in-progress");

    phase = "both";
    const fpBoth = await adapter.fingerprint();
    expect(fpBoth).not.toBe(fpSelf);
    q = await adapter.fetchQueue();
    forge = q.bots.find((b) => b.name === "Forge")!;
    expect(forge.selfWorking).toBe(true);
    expect(forge.workerCount).toBe(2);
    expect(forge.workers?.map((w) => w.label)).toEqual(["Run E2E suite #374", "Capture @2x shots"]);
    expect(resolveBotMotion(forge).kind).toBe("both");

    phase = "worker";
    const fpWorker = await adapter.fingerprint();
    expect(fpWorker).not.toBe(fpBoth);
    q = await adapter.fetchQueue();
    forge = q.bots.find((b) => b.name === "Forge")!;
    expect(forge.selfWorking).toBe(false);
    expect(forge.workerCount).toBe(2);
    expect(resolveBotMotion(forge).kind).toBe("worker");
  });

  test("OrcaAdapter degrades safely without errors when worktree ps / bot work list fail", async () => {
    const runner: Runner = async (args) => {
      if (args[0] === "bot" && args[1] === "list") {
        return ok({
          bots: [
            { id: "1", name: "IdleBot", paused: false, chats: { count: 1 } },
            { id: "2", name: "LegacyBot", paused: false, chats: { count: 1 } },
          ],
        });
      }
      if (args[0] === "bot" && args[1] === "item" && args[2] === "list") {
        const bot = args[args.indexOf("--bot") + 1];
        return ok({ items: [], counts: { needs_you: 0, in_progress: bot === "LegacyBot" ? 2 : 0 } });
      }
      // Simulate unavailable or broken subcommands
      return { code: 127, stdout: "not json", stderr: "subcommand not found" };
    };

    const adapter = new OrcaAdapter(runner, register);
    const q = await adapter.fetchQueue();
    expect(q.errors).toEqual([]);
    const idle = q.bots.find((b) => b.name === "IdleBot")!;
    expect(idle.selfWorking).toBe(false);
    expect(idle.workerCount).toBe(0);
    expect(idle.workers).toEqual([]);
    expect(resolveBotMotion(idle).kind).toBe("idle");

    const legacy = q.bots.find((b) => b.name === "LegacyBot")!;
    expect(legacy.inProgress).toBe(2);
    expect(legacy.workerCount).toBe(0);
    expect(legacy.workers).toEqual([]);
    // Legacy compatibility: when CLI probe failed and inProgress > 0, solid arc remains visible.
    expect(resolveBotMotion(legacy).kind).toBe("self");
  });

  test("mergeBots combines Orca and external HTTP/MCP agent statuses cleanly", () => {
    const orca: BotStatus[] = [
      {
        id: "1",
        name: "ReleaseBot",
        paused: false,
        chats: 2,
        needsYou: 1,
        inProgress: 2,
        led: "needs-you",
        selfWorking: false,
        workerCount: 1,
        workers: [{ label: "Checksums", itemNumber: 95, state: "working" }],
      },
    ];
    const external: BotStatus[] = [
      {
        id: "inbox:ReleaseBot",
        name: "ReleaseBot",
        paused: false,
        chats: 0,
        needsYou: 1,
        inProgress: 0,
        led: "needs-you",
        selfWorking: true,
        workerCount: 1,
        workers: [
          { label: "Checksums", itemNumber: 95, state: "working" },
          { label: "Release notes", itemNumber: 96, state: "working" },
        ],
      },
      {
        id: "inbox:ExternalAgent",
        name: "ExternalAgent",
        paused: false,
        chats: 0,
        needsYou: 1,
        inProgress: 0,
        led: "needs-you",
        selfWorking: false,
        workerCount: 0,
        workers: [],
      },
    ];
    const merged = mergeBots(orca, external);
    expect(merged).toHaveLength(2);
    const rel = merged[0]!;
    expect(rel.needsYou).toBe(2);
    expect(rel.selfWorking).toBe(true);
    expect(rel.workerCount).toBe(2);
    expect(rel.workers).toHaveLength(2);
    expect(resolveBotMotion(rel).kind).toBe("both");
    expect(resolveBotMotion(merged[1]!).kind).toBe("idle");
  });

  test("SANDBOX_BOTS reproduces all 4 Proposal B states (both, worker, self, idle)", () => {
    const kinds = new Map(SANDBOX_BOTS.map((b) => [b.name, resolveBotMotion(b).kind]));
    expect(kinds.get("ReleaseBot")).toBe("both");
    expect(kinds.get("DesignBot")).toBe("worker");
    expect(kinds.get("OpsBot")).toBe("self");
    expect(kinds.get("EditorialBot")).toBe("idle");
    expect(kinds.get("BuildBot")).toBe("worker");
  });

  test("rail title and accessible name use the correct worker count in both motion states", () => {
    const previous = getLocale();
    try {
      setLocale("en", { persist: false });
      expect(railWorkerStatus("worker", 1)).toBe("1 background worker running (available)");
      expect(railWorkerStatus("worker", 2)).toBe("2 background workers running (available)");
      expect(railWorkerStatus("both", 1)).toBe("Bot replying · 1 background worker running");
      expect(railWorkerStatus("both", 2)).toBe("Bot replying · 2 background workers running");
      setLocale("ja", { persist: false });
      for (const n of [1, 2]) {
        expect(railWorkerStatus("worker", n)).toBe(`裏ワーカー ${n} 件作業中（すぐ会話可）`);
        expect(railWorkerStatus("both", n)).toBe(`本人が応答中・裏ワーカー ${n} 件作業中`);
      }
    } finally {
      setLocale(previous, { persist: false });
    }
  });

  test("client rail-motion modules never use innerHTML (XSS-safe DOM/SVG construction)", () => {
    for (const rel of ["src/client/rail.ts", "src/client/rail-motion.ts", "src/client/agent-dialog.ts"]) {
      const src = readFileSync(join(ROOT, rel), "utf8");
      expect(src).not.toMatch(/\.\s*(?:innerHTML|outerHTML)\b/);
    }
  });
});
