// Exercise the real routes, stores and MCP bridge. Only process boundaries are fake.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/server/index";
import { buildQuestionCard, parsePlainOption, stripControlDirectives } from "../../src/server/ask";
import { executeAction, runBounded, type ActionRunners } from "../../src/server/actions";
import type { Runner, RunResult } from "../../src/server/orca-adapter";
import { BotAvatars } from "../../src/server/bot-avatars";
import { buildMediaPolicy } from "../../src/server/security";
import { CHAT_ATTACH_FORMATS } from "../../src/shared/agent-chat";
import type { WhitelistedAction } from "../../src/shared/types";

const SHA = "ab".repeat(20);
const done = { id: "item_done", itemId: 12, expectedVersion: 8 } as const;
const merge = { id: "gh_pr_merge", repo: "acme/widget", prNumber: 77, expectedHeadSha: SHA } as const;
const preset = { id: "preset_runbook", presetId: "publish", params: { target: "blue" } } as const;
const config = {
  id: "publish", label: { ja: "公開", en: "Publish" }, timeoutMs: 60_000, command: "/opt/example/publish",
  argsTemplate: ["--target={{target}}", "{{target}}"], paramsSchema: { target: { required: true, pattern: "^[a-z-]+$", maxLength: 6 } },
};
const item = { number: 12, title: "Task", owner: { name: "Ops" }, status: "needs-you", version: 8, links: [] };
const pr = {
  state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", headRefOid: SHA.toUpperCase(),
  reviewDecision: "APPROVED", statusCheckRollup: ["SUCCESS", "NEUTRAL", "SKIPPED"].map(conclusion => ({ status: "COMPLETED", conclusion })),
};
const secret = "test-sensitive-value /private/example/file";
const ok = (data: unknown = {}) => ({ code: 0, stdout: JSON.stringify(data), stderr: "" });
const token = "action-layer-ephemeral-token-0123456789";
const origin = new URL(process.env.SWIPEDECK_URL ?? "http://127.0.0.1:0");
let dir: string;
let path: string;
let calls: string[][];
let currentItem: Record<string, unknown>;
let currentPr: Record<string, unknown>;
let execute: () => Promise<RunResult>;
let previous: Array<[string, string | undefined]>;
let runners: ActionRunners;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sd-actions-"));
  path = join(dir, "presets.json");
  previous = ["SWIPEDECK_ACTION_PRESETS_PATH", "SWIPEDECK_ACTION_ALLOWED_REPOS"].map(k => [k, process.env[k]]);
  process.env.SWIPEDECK_ACTION_PRESETS_PATH = path;
  delete process.env.SWIPEDECK_ACTION_ALLOWED_REPOS;
  currentItem = { ...item };
  currentPr = { ...pr };
  execute = async () => ok();
  calls = [];
  runners = {
    orca: async args => {
      calls.push(["orca", ...args]);
      return args[2] === "show" ? ok({ ok: true, result: { item: currentItem } }) : execute();
    },
    gh: async args => {
      calls.push(["gh", ...args]);
      return args[1] === "view" ? ok(currentPr) : execute();
    },
    preset: async (args, ms) => {
      calls.push([...args, String(ms)]);
      return execute();
    },
  };
});
afterEach(() => {
  for (const [k, v] of previous) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

function harness(runner?: Runner) {
  const app = createApp({
    providers: runner ? "all" : "inbox", runner, actionRunners: runners, inboxToken: token,
    inboxStorePath: join(dir, "inbox.json"), historyStorePath: join(dir, "history.json"),
    metricsPath: join(dir, "metrics-events.jsonl"), lexiconPath: join(dir, "lexicon.md"), questionGateEnabled: false,
    agentActivityPath: null, notifySettingsPath: null, railPrefsPath: null, historyMediaDir: null, chatReadStatePath: null,
    chatAttachmentsDir: join(dir, "uploads"), inboxChannelsPath: null, botReplyAttachmentsStorePath: null,
    mediaPolicy: buildMediaPolicy({ roots: [dir] }), botAvatars: new BotAvatars({ botsDir: dir, assetsDir: dir }), log: () => {},
  });
  async function request(route: string, body?: unknown, bearer = true) {
    const browser = !route.startsWith("/api/inbox") && route !== "/mcp";
    const headers: Record<string, string> = { host: origin.host, accept: "application/json" };
    if (browser) Object.assign(headers, { origin: origin.origin, "x-swipedeck-token": app.token });
    else if (bearer) headers.authorization = "Bearer " + token;
    if (body && !(body instanceof FormData)) headers["content-type"] = "application/json";
    const response = await app.fetch(new Request(new URL(route, origin), {
      method: body ? "POST" : "GET", headers, body: body instanceof FormData ? body : JSON.stringify(body),
    }));
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, bytes: Buffer.byteLength(text), json: JSON.parse(text) };
  }
  const mcp = (name: string, args: unknown) => request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  async function ask(action: unknown = done, extras: object = {}) {
    const r = await request("/api/inbox/asks", { ...question(action), ...extras });
    expect(r.status, r.text).toBe(201);
    const { id, itemNumber, agent } = r.json.ask;
    return { cardId: "inbox:" + id, itemNumber, botName: agent, confirmLive: true, mode: "live", direction: "right", requestId: crypto.randomUUID() };
  }
  return { app, request, mcp, ask, decide: (body: unknown) => request("/api/decide", body) };
}
function question(action?: unknown) {
  return { title: "Task", agent: "Ops", question: "Proceed?", options: [{ label: "Yes", action }, { label: "Review" }] };
}
function writePreset(p: object = config) { writeFileSync(path, JSON.stringify({ presets: [p] })); }
const run = (a: WhitelistedAction) => executeAction(a, runners, { held: true });

describe("allowlisted execution", () => {
  test("exact item argv, a literal note, mandatory version and no forced closure", async () => {
    for (const [action, args] of [
      [{ ...done, note: "Approved with spaces" }, ["done", "12", "--note", "Approved with spaces"]],
      [{ ...done, id: "item_cancel", reason: "  Already resolved " }, ["cancel", "12", "--reason", "Already resolved"]],
      [{ ...done, id: "item_wait", note: "External review" }, ["set", "12", "--expected-version", "8", "--status", "waiting", "--note", "External review"]],
    ] as const) {
      const h = harness();
      const response = await h.decide(await h.ask(action));
      expect(response.json).toMatchObject({ handling: "action_executed", wakeTriggered: false, actionOutcome: { actionId: action.id, status: "executed" } });
      expect(calls.splice(0)).toEqual([["orca", "bot", "item", "show", "12", "--json"], ["orca", "bot", "item", ...args]]);
    }
  });

  test("status, version, malformed links, linked PRs, active waits and workers fail closed", async () => {
    for (const [patch, reasonCode] of [
      [{ version: 9 }, "version_mismatch"], [{ version: "8" }, "version_mismatch"], [{ status: "done" }, "item_not_pending"],
      [{ number: 7 }, "invalid_target"], [{ links: null }, "preflight_failed"], [{ links: [{ kind: "pr", state: "OPEN" }] }, "open_pr"],
      [{ links: [{ kind: "pull_request", state: "DRAFT" }] }, "open_pr"], [{ liveWorkers: 1 }, "live_worker"],
      [{ links: [{ kind: "dispatch", status: "running" }] }, "live_worker"], [{ activeWaits: ["wait"] }, "active_wait"],
      [{ links: [{ kind: "automation" }] }, "active_wait"],
    ] as const) {
      currentItem = { ...item, ...patch };
      for (const action of [done, { ...done, id: "item_cancel", reason: "Redundant" }, { ...done, id: "item_wait", note: "CI" }] as const) {
        if (action.id === "item_wait" && ["open_pr", "active_wait"].includes(reasonCode)) continue;
        expect(await run(action)).toMatchObject({ handling: "action_required", wakeTriggered: true, actionOutcome: { status: "fallback_preflight", reasonCode, fallbackWake: true } });
        expect(calls.splice(0)).toHaveLength(1);
      }
    }
    currentItem = { ...item, links: [{ kind: "pr", state: "OPEN" }], activeWaits: 1 };
    expect((await run({ ...done, id: "item_wait", note: "CI" })).wakeTriggered).toBe(false);
  });

  test("merge needs a hold, compares normalized SHA and passes literal method flags", async () => {
    const h = harness();
    for (const method of [undefined, "merge", "rebase"] as const) {
      const payload = await h.ask({ ...merge, method, expectedHeadSha: SHA.toUpperCase(), deleteBranch: !!method });
      expect((await h.decide(payload)).json.code).toBe("hold_required");
      expect(calls).toEqual([]);
      expect((await h.decide({ ...payload, requestId: crypto.randomUUID(), confirmIrreversible: true })).json.handling).toBe("action_executed");
      expect(calls.splice(0)).toEqual([
        ["gh", "pr", "view", "77", "-R", "acme/widget", "--json", "state,isDraft,mergeable,mergeStateStatus,headRefOid,statusCheckRollup,reviewDecision"],
        ["gh", "pr", "merge", "77", "-R", "acme/widget", "--" + (method ?? "squash"), "--match-head-commit", SHA, ...(method ? ["--delete-branch"] : [])],
      ]);
    }
  });

  test("rejects stale, blocked, draft, unreviewed changes, unknown and unfinished checks before merge", async () => {
    process.env.SWIPEDECK_ACTION_ALLOWED_REPOS = "other/repo";
    expect((await run(merge)).actionOutcome.reasonCode).toBe("repo_not_allowed");
    expect(calls).toEqual([]);
    process.env.SWIPEDECK_ACTION_ALLOWED_REPOS = "other/repo, Acme/Widget";
    const bad = ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STALE", "UNKNOWN", undefined];
    for (const patch of [
      { state: "CLOSED" }, { isDraft: true }, { isDraft: null }, { headRefOid: "b".repeat(40) }, { headRefOid: null },
      { statusCheckRollup: [{ __typename: "StatusContext", state: "SUCCESS" }] }, { statusCheckRollup: [{ status: "COMPLETED", conclusion: ["SUCCESS"] }] },
      { mergeable: "UNKNOWN" }, { mergeStateStatus: "BEHIND" }, { reviewDecision: "CHANGES_REQUESTED" }, { statusCheckRollup: null },
      ...bad.map(conclusion => ({ statusCheckRollup: [...pr.statusCheckRollup, { status: "COMPLETED", conclusion }] })),
      ...["PENDING", "IN_PROGRESS", "QUEUED", "EXPECTED", undefined].map(status => ({ statusCheckRollup: [{ status, conclusion: "SUCCESS" }] })),
    ]) {
      currentPr = { ...pr, ...patch };
      expect(await run(merge)).toMatchObject({ handling: "action_required", wakeTriggered: true, actionOutcome: { status: "fallback_preflight", fallbackWake: true } });
      expect(calls.splice(0)).toHaveLength(1);
    }
  });

  test("preflight CLI failures, timeouts and invalid JSON never become successes", async () => {
    for (const value of [{ ...ok(), timedOut: true }, { code: 1, stderr: secret, stdout: "" }, { ...ok(), stdout: "[" }]) {
      runners.orca = async () => value;
      expect((await run(done)).actionOutcome.status).toBe("fallback_preflight");
    }
  });

  test("mutation nonzero, timeout or exception causes one attempt and an honest, sanitized fallback", async () => {
    writePreset();
    for (const kind of ["nonzero", "timeout", "exception"]) {
      execute = async () => {
        if (kind === "exception") throw new Error(secret);
        return { code: 1, stderr: secret, stdout: secret, timedOut: kind === "timeout" };
      };
      for (const action of [done, merge, preset, { ...done, id: "item_cancel", reason: "Redundant" }, { ...done, id: "item_wait", note: "CI" }] as const) {
        const result = await run(action);
        expect(result).toMatchObject({ handling: "action_required", wakeTriggered: true, actionOutcome: { status: "fallback_error", fallbackWake: true } });
        expect(JSON.stringify(result)).not.toContain(secret);
        expect(calls.splice(0)).toHaveLength(action === preset ? 1 : 2);
      }
    }
  });
});

describe("untrusted input", () => {
  test("rejects commands anywhere, unknown IDs, pollution, malformed targets and unsafe flags through HTTP and MCP", async () => {
    const h = harness();
    const keys = ["__proto__", "prototype", "constructor", "command", "cmd", "shell", "script", "argv", "args", "exec", "eval", "sh", "bash", "env", "cwd"];
    const invalid = [
      { id: "custom" }, { id: "item_done" }, { ...done, itemId: -1 }, { ...done, expectedVersion: 0 }, { ...done, itemId: Number.MAX_SAFE_INTEGER + 1 },
      { ...done, note: " --force" }, { ...done, note: "a\u0000b" }, { ...done, id: "item_wait", note: "a\nb" },
      { ...done, id: "item_cancel", reason: "" }, { ...done, id: "item_cancel", reason: "x".repeat(201) },
      { ...merge, method: "--auto" }, { ...merge, deleteBranch: "true" }, { ...merge, prNumber: 1.2 }, { ...merge, expectedHeadSha: "1234" },
      ...["-R/a", "foo/-b", "x/..", "x/a/b", "x/a b", "x/\u0000"].map(repo => ({ ...merge, repo })),
      { ...preset, params: { target: "a\tb" } }, { ...preset, presetId: "../cmd" }, { ...done, force: true },
    ];
    for (const body of [
      ...invalid.map(question),
      { title: "Action outside option", action: done },
      ...keys.flatMap(k => [
        { ...question(done), [k]: "x" }, { title: "Bad", options: [{ label: "No", [k]: "x" }] },
        question({ ...done, [k]: "x" }), question({ ...preset, params: { [k]: "x" } }),
      ]),
      ...["action:bad", "action:item_done(cmd=abc)", "action:record_only / action:item_wait", "action:preset_runbook(preset=run,argv=x)"].map(detail => ({ title: "T", options: [{ label: "X", detail }] })),
    ]) {
      expect((await h.request("/api/inbox/asks", body)).status, JSON.stringify(body)).toBe(400);
      const rpc = await h.mcp("ask_owner", { ...body, wait: false });
      expect(!!(rpc.json.error || rpc.json.result?.isError), rpc.text).toBe(true);
    }
    expect(calls).toEqual([]);
    expect(h.app.inbox!.pendingCount).toBe(0);
  });
  test("directives preserve slashes, comparison fields and visible text, without inferring a label", () => {
    for (const sep of [" / ", " ／ ", "\n"]) {
      const parts = ["Effect: foo/bar（A／B）", "action:gh_pr_merge(repo=acme/widget,pr=77,sha=" + SHA + ",method=squash)", "Pros: Speed"];
      const raw = parts.join(sep);
      expect(stripControlDirectives(raw)).toBe([parts[0], parts[2]].join(sep));
      expect(parsePlainOption(raw)).toEqual({ reversible: "unknown", effect: "foo/bar（A／B）", pros: "Speed" });
      const q = buildQuestionCard({ options: [{ label: "Go", detail: raw }, { label: "Merge now" }] }, 0);
      expect(q.choices.right).toMatchObject({ irreversible: true, action: { id: "gh_pr_merge" } });
      expect(q.choices.left?.action).toBeUndefined();
      expect(JSON.stringify(q)).not.toContain("action:");
      expect(JSON.stringify(q)).not.toContain(SHA);
    }
    expect(stripControlDirectives("Effect: A / Pros: B ／ action:record_only ／ Cons: C")).toBe("Effect: A / Pros: B ／ Cons: C");
    expect(buildQuestionCard({ options: [{ label: "Go", detail: "action:item_done(shell=bad)" }] }, 0).choices.right?.action).toBeUndefined();
    const invalid = { label: "No", detail: "action:item_done", argv: ["--force"] };
    expect(buildQuestionCard({ options: [invalid] }, 0).choices.right?.action).toBeUndefined();
  });
});

describe("server-only preset registry", () => {
  test("a parameterless preset can omit paramsSchema without accepting placeholders or input keys", async () => {
    const { paramsSchema: _schema, ...fixed } = config;
    const action = { id: "preset_runbook", presetId: fixed.id } as const;
    writePreset({ ...fixed, argsTemplate: ["--report"] });
    expect(await run(action)).toMatchObject({ handling: "action_executed", wakeTriggered: false });
    expect(calls.splice(0)).toEqual([[fixed.command, "--report", "30000"]]);
    expect((await run(preset)).actionOutcome.reasonCode).toBe("params_invalid");
    writePreset(fixed); // The template still refers to {{target}}.
    expect((await run(action)).actionOutcome.reasonCode).toBe("preset_invalid");
    writePreset({ ...fixed, argsTemplate: [], paramsSchema: null });
    expect((await run(action)).actionOutcome.reasonCode).toBe("preset_invalid");
    expect(calls).toEqual([]);
  });

  test("requires explicit hold when irreversible, interpolates individual arguments and caps duration", async () => {
    writePreset({ ...config, irreversible: true });
    const h = harness();
    const payload = await h.ask(preset);
    expect(h.app.inbox!.pendingCards()[0]!.risk.irreversible).toBe(true);
    expect((await h.decide(payload)).json.code).toBe("hold_required");
    expect(calls).toEqual([]);
    const accepted = await h.decide({ ...payload, confirmIrreversible: true, requestId: crypto.randomUUID() });
    expect(accepted.json.actionOutcome.status).toBe("executed");
    expect(calls).toEqual([["/opt/example/publish", "--target=blue", "blue", "30000"]]);
  });
  test("invalid, absent, malformed, shell, unsafe regex and missing/unknown parameter definitions fail closed", async () => {
    expect((await run(preset)).actionOutcome.reasonCode).toBe("preset_invalid");
    writeFileSync(path, "{");
    expect((await run(preset)).actionOutcome.reasonCode).toBe("preset_invalid");
    for (const patch of [
      { id: "missing" }, { label: { en: "Hi" } }, { irreversible: "yes" }, { command: "sh" }, { command: "/bin/bash" },
      { command: "/bin/zsh" }, { command: "unlisted" }, { command: "/usr/bin/env" }, { cwd: "/tmp" }, { argsTemplate: "--target" },
      { argsTemplate: ["{{bad}}"] }, { argsTemplate: ["{{target"] }, { argsTemplate: ["--force"] }, { timeoutMs: -1 },
      { paramsSchema: { target: { ...config.paramsSchema.target, pattern: "^(a+)+$" } } }, { preflight: { type: "custom" } },
    ]) {
      writePreset({ ...config, ...patch });
      expect(await run(preset)).toMatchObject({ wakeTriggered: true, actionOutcome: { status: "fallback_preflight", reasonCode: "preset_invalid" } });
    }
    writePreset();
    for (const params of [{ target: "UPPER" }, { target: "toolong" }, { target: "-flag" }, { target: "blue", other: "x" }, {}] as Record<string,string>[]) {
      expect((await run({ ...preset, params })).actionOutcome.reasonCode).toBe("params_invalid");
    }
    expect(calls).toEqual([]);
    writePreset({ ...config, paramsSchema: { target: { ...config.paramsSchema.target, allowLeadingDash: true } } });
    expect((await run({ ...preset, params: { target: "-safe" } })).actionOutcome.status).toBe("executed");
  });
  test("item and PR guards run before server-configured programs", async () => {
    writePreset({ ...config, preflight: { type: "itemVersion", itemId: 12 } });
    expect((await run(preset)).actionOutcome.reasonCode).toBe("invalid_target");
    expect((await run({ ...preset, expectedVersion: 9 })).actionOutcome.reasonCode).toBe("version_mismatch");
    writePreset({ ...config, preflight: { type: "ghPrClean", repo: merge.repo, prNumber: 77 } });
    expect((await run({ ...preset, expectedHeadSha: "c".repeat(40) })).actionOutcome.reasonCode).toBe("head_mismatch");
    expect(calls.map(c => c[0])).toEqual(["orca", "gh"]);
    expect((await run({ ...preset, expectedHeadSha: SHA })).actionOutcome.status).toBe("executed");
    expect(calls.at(-1)![0]).toBe(config.command);
  });
  test("real bounded runner kills a timed out local fixture and rejects oversized output", async () => {
    const file = join(dir, "fake.ts");
    writeFileSync(file, 'await Bun.sleep(30000);');
    expect((await runBounded([process.execPath, file], 70)).timedOut).toBe(true);
    writeFileSync(file, 'console.error("x".repeat(2048))');
    expect((await runBounded([process.execPath, file], 3000, 256)).code).not.toBe(0);
  });
});

describe("escalation and exactly-once settlement", () => {
  test("every attachment format vetoes a bound action before preflight", async () => {
    const h = harness();
    for (const [ext, spec] of Object.entries(CHAT_ATTACH_FORMATS)) {
      const file = { id: "a".repeat(32), name: "review" + ext, mime: spec.mime, kind: spec.kind, size: 1 };
      const payload = { ...await h.ask(), answers: [{ q: 0, dir: "right", attachments: [file] }] };
      const response = await h.decide(payload);
      expect(response.json, ext).toMatchObject({
        handling: "action_required", wakeTriggered: true,
        actionOutcome: { status: "escalated", reasonCode: "escalated_attachment" },
      });
    }
    expect(calls).toEqual([]);
  });

  test("files override legacy wake:none and survive a free-answer handoff and replay", async () => {
    const h = harness();
    const form = new FormData();
    form.set("file", new File(["x,y\n1,2"], "review.csv", { type: "text/csv" }));
    const upload = await h.request("/api/comment/attachment", form);
    expect(upload.status).toBe(201);
    const file = upload.json.attachment;
    const options = [{ label: "Done", wake: "none", onSelect: "done" }];
    for (const override of [{ attachmentIds: [file.id] }, { attachments: [file] }]) {
      const result = await h.decide({ ...await h.ask(done, { options }), ...override });
      expect(result.json).toMatchObject({ handling: "action_required", wakeTriggered: true });
      expect(result.json).not.toHaveProperty("onSelect");
    }
    const target = await h.ask(done, {
      question: undefined, options: undefined,
      questions: [{ prompt: "First?", options: question(done).options }, { prompt: "Next?", options }],
    });
    const payload = { ...target, answers: [{ q: 0, comment: "", attachmentIds: [file.id] }, { q: 1, dir: "right" }] };
    const result = await h.decide(payload);
    expect(result.json).toMatchObject({ handling: "action_required", wakeTriggered: true });
    expect(result.json).not.toHaveProperty("actionOutcome");
    const restarted = harness();
    expect((await restarted.decide(payload)).json).toMatchObject({ replayed: true, wakeTriggered: true });
    const askId = target.cardId.slice(6);
    for (const view of ["minimal", "standard", "full"]) {
      const reply = await restarted.mcp("get_answer", { askId, view });
      expect(reply.json.result.structuredContent).toMatchObject({ handling: "action_required", wakeTriggered: true });
      expect(reply.text).toContain(`/api/inbox/attachments/${file.id}`);
    }
    expect(calls).toEqual([]);
  });

  test("a note on a normal choice does not attribute an escalation to its sibling", async () => {
    const h = harness();
    const payload = await h.ask();
    const ordinary = await h.decide({ ...payload, direction: "left", note: "Review first" });
    expect(ordinary.status).toBe(200);
    expect(ordinary.json.handling).toBe("action_required");
    expect(ordinary.json).not.toHaveProperty("actionOutcome");
    const saved = h.app.inbox!.get(payload.cardId.slice(6))!.resolution!;
    expect(saved.answers?.[0]?.label).toBe("Review");
    expect(saved.note).toBe("Review first");
    expect(saved).not.toHaveProperty("actionOutcome");
    expect(h.app.metrics.summarize({ window: "all" }).actions.totalAttempted).toBe(0);
    const selected = await h.decide({ ...await h.ask(), answers: [{ q: 0, options: [1, 0] }], note: "Review both" });
    expect(selected.json.actionOutcome).toMatchObject({ actionId: "item_done", reasonCode: "escalated_note" });
    expect(calls).toEqual([]);
  });

  test("loading edited inbox options strips invalid actions and preserves valid siblings", async () => {
    const h = harness();
    const payload = await h.ask(done, { options: [
      { label: "Bad command", action: done }, { label: "Bad ID", action: done },
      { label: "Missing version", action: done }, { label: "Good", action: done },
    ] });
    const file = join(dir, "inbox.json");
    const data = JSON.parse(readFileSync(file, "utf8"));
    const options = data.asks[0].questions[0].options;
    options[0].action.command = secret;
    options[1].action.id = "unknown";
    delete options[2].action.expectedVersion;
    writeFileSync(file, JSON.stringify(data));
    const restarted = harness();
    const reply = await restarted.request("/api/inbox/asks/" + payload.cardId.slice(6));
    expect(reply.status).toBe(200);
    expect(reply.text).not.toContain(secret);
    expect(reply.json.ask.questions[0].options).toEqual([
      { label: "Bad command" }, { label: "Bad ID" }, { label: "Missing version" }, { label: "Good", action: done },
    ]);
    const card = restarted.app.inbox!.pendingCards()[0]!;
    expect(card.choices.right?.action).toBeUndefined();
    expect(card.choices.down?.action).toEqual({ id: "item_done" });
    expect((await restarted.decide(payload)).json).not.toHaveProperty("actionOutcome");
    expect(calls).toEqual([]);
  });

  test("all owner overrides skip every runner, including per-step answers and mixed sequences", async () => {
    const h = harness();
    const check = async (payload: object, reason: string, route = "/api/decide") => {
      const r = await h.request(route, payload);
      expect(r.status, r.text).toBe(200);
      expect(r.json).toMatchObject({ handling: "action_required", wakeTriggered: true,
        actionOutcome: { actionId: "item_done", status: "escalated", reasonCode: "escalated_" + reason } });
      expect(calls).toEqual([]);
    };
    await check({ ...await h.ask(), note: "Check this first" }, "note");
    await check({ ...await h.ask(), text: "Please check" }, "comment", "/api/comment");
    await check({ ...await h.ask(), reason: "context" }, "clarify", "/api/clarify");
    await check({ ...await h.ask(), attachments: [{}] }, "attachment");
    await check({ ...await h.ask(), attachmentIds: ["abc"] }, "attachment");
    const data = new FormData();
    data.set("file", new File(["needs review"], "note.txt", { type: "text/plain" }));
    const file = await h.request("/api/comment/attachment", data);
    expect(file.status, file.text).toBe(201);
    await check({ ...await h.ask(), attachmentIds: [file.json.attachment.id], text: "" }, "attachment", "/api/comment");
    await check({ ...await h.ask(), answers: [{ q: 0, options: [0, 1] }] }, "multi");
    const sequence = async (a: unknown, b: unknown) => h.ask(done, {
      question: undefined, options: undefined,
      questions: [{ prompt: "First?", options: question(a).options }, { prompt: "Second?", options: question(b).options }],
    });
    const picks = [{ q: 0, dir: "right" }, { q: 1, dir: "right" }];
    await check({ ...await sequence(done, done), answers: picks }, "multi");
    await check({ ...await sequence(done, undefined), answers: [picks[0], { q: 1, comment: "Explain" }] }, "comment");
    await check({ ...await sequence(done, done), answers: [picks[0], { q: 1, comment: "", attachmentIds: [file.json.attachment.id] }] }, "attachment");
    const record = { id: "record_only", onSelect: "done" };
    expect((await h.decide({ ...await sequence(record, record), answers: picks })).json).toMatchObject({
      handling: "record_only", wakeTriggered: false, onSelect: "done", actionOutcome: { status: "executed" },
    });
    expect(calls).toEqual([]);
    expect((await h.decide({ ...await h.ask(), answers: [{ q: 0, options: [0] }] })).json.handling).toBe("action_executed");
  });

  test("a note vetoes even an automatic hold operation and a deadline cannot authorize it", async () => {
    const h = harness();
    const r = await h.decide({ ...await h.ask(merge), note: "Check again" });
    expect(r.json.actionOutcome).toMatchObject({ status: "escalated", reasonCode: "escalated_note" });
    const target = await h.ask(merge, { recommended: 0, onTimeout: "recommended", expiresAt: Date.now() + 10_000,
      options: [{ label: "Merge", reversible: true, action: merge }] });
    h.app.inbox!.sweepExpired(Date.now() + 60_000);
    expect(h.app.inbox!.get(target.cardId.slice(6))?.resolution?.appliedDefault?.action).toBe("stop");
    expect(calls).toEqual([]);
  });

  test("concurrent replay joins, another tap and cancellation are refused, restart replays only the receipt", async () => {
    writePreset();
    for (const action of [done, { ...done, id: "item_cancel", reason: "Duplicate" }, { ...done, id: "item_wait", note: "Review" }, merge, preset]) {
      const h = harness();
      const payload = { ...await h.ask(action), confirmIrreversible: true };
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<RunResult>();
      execute = () => { started.resolve(); return release.promise; };
      const first = h.decide(payload);
      await started.promise;
      const replay = h.decide(payload);
      const duplicate = await h.decide({ ...payload, requestId: crypto.randomUUID() });
      expect(duplicate.status).toBe(409);
      expect(() => h.app.inbox!.cancel(payload.cardId.slice(6))).toThrow();
      const crash = harness();
      expect(crash.app.inbox!.get(payload.cardId.slice(6))?.resolution?.actionOutcome?.reasonCode).toBe("action_unconfirmed");
      release.resolve(ok());
      const [actual, joined] = await Promise.all([first, replay]);
      expect(actual.json.actionOutcome.status).toBe("executed");
      expect(joined.json.actionOutcome).toEqual(actual.json.actionOutcome);
      expect((await h.decide(payload)).json.replayed).toBe(true);
      const restarted = harness();
      const response = await restarted.decide(payload);
      expect(response.json.replayed).toBe(true);
      expect(response.json.actionOutcome).toEqual(actual.json.actionOutcome);
      expect(calls.splice(0)).toHaveLength(action === preset ? 1 : 2);
    }
  });

  test("version drift and execution error preserve original answers and emit sanitized, scoped telemetry once", async () => {
    const h = harness();
    const ask = () => h.ask({ ...done, note: secret }, { title: secret, agent: "Ｏps   Team" });
    currentItem.version = 9;
    const stale = await ask();
    const response = await h.decide(stale);
    expect(response.json.actionOutcome.reasonCode).toBe("version_mismatch");
    expect((await h.decide(stale)).json.replayed).toBe(true);
    currentItem.version = 8;
    await h.decide(await ask());
    await h.decide({ ...await ask(), note: secret });
    execute = async () => ({ code: 42, stdout: secret, stderr: secret });
    await h.decide(await ask());
    await h.decide(await h.ask({ id: "record_only" }, { agent: "Other" }));
    const read = await h.request("/api/inbox/asks/" + stale.cardId.slice(6));
    expect(read.json.ask.resolution).toMatchObject({
      handling: "action_required", wakeTriggered: true, answers: [{ label: "Yes" }], actionOutcome: { status: "fallback_preflight" },
    });
    const metrics = "/api/inbox/metrics";
    expect((await h.request(metrics, undefined, false)).status).toBe(401);
    for (const window of ["7d", "all"]) {
      const scoped = await h.request(metrics + "?window=" + window + "&agent=ops%20Team");
      expect(scoped.headers.get("cache-control")).toContain("no-store");
      expect(scoped.json.actions).toEqual({
        totalAttempted: 4, executedZeroWake: 1, zeroWakeActionRate: 0.25, byActionId: { item_done: 4 },
        fallbackToWake: { total: 2, preflight: 1, error: 1, byReasonCode: { version_mismatch: 1, execution_failed: 1 } },
        escalatedToWake: { total: 1, byReasonCode: { escalated_note: 1 } },
      });
    }
    expect((await harness().request(metrics)).json.actions.totalAttempted).toBe(5);
    const file = join(dir, "metrics-events.jsonl");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const events = readFileSync(file, "utf8");
    expect(events).not.toMatch(/test-sensitive|private\/example|ephemeral-token|Proceed|Yes|sd-actions-/);
    expect(events).toContain('"durationMs"');
    expect(events).toContain('"wakeTriggered":false');
    expect(readFileSync(join(dir, "history.json"), "utf8")).not.toContain(secret);
  });
});

describe("Orca delivery and projection compatibility", () => {
  test("explicit Orca actions use the loaded version and hand off only when needed", async () => {
    let detail = "Effect: Save / action:item_done";
    let event = 1;
    const sent: string[] = [];
    const watched: string[] = [];
    let unreadable = false;
    const runner: Runner = async args => {
      if (unreadable && args[2] === "show") return { code: 1, stdout: "", stderr: "down" };
      if (args[0] === "orchestration") {
        sent.push(readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
        return ok();
      }
      const result = args[1] === "list" ? { bots: [{ name: "Ops", id: "b1" }] }
        : args[2] === "list" ? { items: [item] }
        : args[2] === "show" ? {
            item, events: [{ id: "e" + event, kind: "commented", actor: { kind: "bot" }, data: {
              ask: { questions: [{ prompt: "Proceed?", options: [{ label: "Go", detail }, { label: "Later" }] }] },
            } }],
          } : { chats: [] };
      return ok({ ok: true, result });
    };
    const h = harness(runner);
    h.app.chatUnread.watchAgent = name => { watched.push(name); return true; };
    async function submit(extra: object = {}) {
      const { cards } = await h.app.providerRegistry.fetchQueue();
      const card = cards[0]!;
      expect(JSON.stringify(card)).not.toContain("action:");
      const answer = { mode: "live", confirmLive: true, botName: "Ops", itemNumber: 12, cardId: card.id, direction: "right", requestId: crypto.randomUUID(), ...extra };
      const r = await h.decide(answer);
      expect(r.status, r.text).toBe(200);
      expect((await h.decide(answer)).json.replayed).toBe(true);
      return r.json;
    }
    const result = await submit();
    expect(result).toMatchObject({ handling: "action_executed", wakeTriggered: false, actionOutcome: { status: "executed" } });
    expect(sent).toEqual([]);
    expect(watched).toEqual([]);
    expect(calls.splice(0)).toHaveLength(2);
    // The settled item cannot be opened: a card without its ask id is no new question.
    unreadable = true;
    expect((await h.app.providerRegistry.fetchQueue()).cards).toHaveLength(0);
    expect((await harness(runner).app.providerRegistry.fetchQueue()).cards).toHaveLength(0);
    unreadable = false;
    expect((await harness(runner).app.providerRegistry.fetchQueue()).cards).toHaveLength(0);
    event++;
    detail = "action:record_only";
    expect((await submit()).handling).toBe("record_only");
    expect(calls).toEqual([]);
    expect(sent).toEqual([]);
    event++;
    detail = "action:item_wait(note=External check)";
    currentItem.version = 9;
    expect(await submit()).toMatchObject({ handling: "action_required", wakeTriggered: true, actionOutcome: { reasonCode: "version_mismatch", fallbackWake: true } });
    expect(calls.splice(0)).toHaveLength(1);
    expect(sent[0]).toContain("[自動実行フォールバック: item_wait / version_mismatch]");
    expect(sent[0]).toContain("Proceed? → Go");
    event++;
    detail = "action:item_cancel(reason=Already handled)";
    currentItem.version = 8;
    execute = async () => ({ code: 2, stderr: secret, stdout: "" });
    expect((await submit()).actionOutcome.status).toBe("fallback_error");
    expect(calls.splice(0)).toHaveLength(2);
    expect(sent[1]).toContain("[自動実行フォールバック: item_cancel / execution_failed]");
    event++;
    expect((await submit({ note: "A note" })).actionOutcome.status).toBe("escalated");
    expect(calls).toEqual([]);
    expect(sent).toHaveLength(3);
    expect(watched).toEqual(["Ops", "Ops", "Ops"]);
    const history = readFileSync(join(dir, "history.json"), "utf8");
    expect(history).not.toMatch(/test-sensitive|action:|Already handled|External check/);
    expect(history).toContain('"actionOutcome"');
    expect(h.app.metrics.summarize({ window: "all" }).actions.executedZeroWake).toBe(2);
  });

  test("MCP ask_owner and HTTP get/list, MCP get_answer/list_asks preserve compact fields and increasing byte sizes", async () => {
    const h = harness();
    const r = await h.mcp("ask_owner", { ...question(done), wait: false });
    expect(r.json.result.isError).not.toBe(true);
    const id = r.json.result.structuredContent.askId;
    const payload = { cardId: "inbox:" + id, itemNumber: 1, botName: "Ops", direction: "right", mode: "live", confirmLive: true };
    expect((await h.decide(payload)).json.handling).toBe("action_executed");
    const sizes = new Map<string, number[]>();
    for (const view of ["minimal", "standard", "full"]) {
      const routes = {
        http: await h.request("/api/inbox/asks/" + id + "?view=" + view),
        list: await h.request("/api/inbox/asks?status=all&view=" + view),
        mcp: await h.mcp("get_answer", { askId: id, view }),
        mcpList: await h.mcp("list_asks", { status: "all", view }),
      };
      for (const [name, r] of Object.entries(routes)) {
        const data = r.json.result?.structuredContent ?? r.json;
        const ask = data.asks?.[0] ?? data.ask ?? data;
        const outcome = ask.actionOutcome ?? ask.resolution?.actionOutcome;
        expect(outcome, r.text).toMatchObject({ actionId: "item_done", status: "executed" });
        expect("durationMs" in outcome).toBe(view === "full");
        sizes.set(name, [...(sizes.get(name) ?? []), r.bytes]);
      }
    }
    for (const [name, bytes] of sizes) {
      expect(bytes[0], name).toBeLessThan(bytes[1]!);
      expect(bytes[1], name).toBeLessThan(bytes[2]!);
    }
    const fields = ["handling", "actionOutcome", "wakeTriggered"];
    const picked = (await h.request("/api/inbox/asks/" + id + "?fields=" + fields.join(","))).json.ask;
    expect(picked.wakeTriggered).toBe(false);
    expect((await h.mcp("get_answer", { askId: id, fields })).json.result.structuredContent).toEqual(picked);
    expect((await h.mcp("list_asks", { status: "all", fields })).json.result.structuredContent.asks[0]).toEqual(picked);
  });

  test("non-action response sizes match the pre-action 9a85ab8 wire baseline byte for byte", async () => {
    const h = harness();
    const ask = await h.request("/api/inbox/asks", { agent: "Ops", title: "Task", question: "Proceed?", options: [{ label: "Yes" }] });
    const id = ask.json.id;
    const response = await h.decide({ cardId: "inbox:" + id, itemNumber: 1, botName: "Ops", direction: "right", mode: "live", confirmLive: true, requestId: crypto.randomUUID() });
    expect([ask.bytes, response.bytes]).toEqual([415, 115]);
    for (const [view, bytes] of Object.entries({ minimal: [231, 214, 370, 398], standard: [711, 694, 556, 558], full: [797, 780, 1610, 2884] })) {
      const replies = [
        await h.request("/api/inbox/asks/" + id + "?view=" + view),
        await h.request("/api/inbox/asks?status=all&view=" + view),
        await h.mcp("get_answer", { askId: id, view }),
        await h.mcp("list_asks", { status: "all", view }),
      ];
      expect(replies.map(r => r.bytes)).toEqual(bytes);
      for (const reply of replies) expect(reply.text).not.toMatch(/actionOutcome|wakeTriggered|actionId/);
    }
  });
});
