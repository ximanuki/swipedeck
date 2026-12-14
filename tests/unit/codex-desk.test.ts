import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { CodexDesk, ConversationChanged, bind, loadBinding, parseQuestion, type Binding, type Resume } from "../../src/server/codex/desk";
import { CodexConnection, replyMessage, type AppServer } from "../../src/server/codex/app-server";
import { GenericInbox, type InboxAskView, type InboxResolution } from "../../src/server/inbox";
import { createApp } from "../../src/server";
import { inboxHistoryRecord } from "../../src/server/providers/inbox-provider";
import { buildAllowedHosts } from "../../src/server/security";
import { phase } from "../../src/client/codex-receipt";

const q = {
  title: "場所の相談", question: "朝の集合場所はどちらにしますか？", context: "会場を決めたい。",
  options: [{ label: "甲", detail: "駅のそば" }, { label: "乙", detail: "川のそば" }],
};
const binding = () => bind({ id: randomUUID(), firstTurn: randomUUID() }, q);
const live = (ask: InboxAskView) => ({
  botName: ask.agent, cardId: ask.cardId, itemNumber: ask.itemNumber, mode: "live" as const, confirmLive: true,
});
const ok: Resume = async (thread, answer, h) => {
  h.beforeStart();
  h.onStarted(thread.id, randomUUID());
  return "回答を受領";
};

function scenario() {
  let stored = binding();
  const inbox = new GenericInbox({ storePath: null, register: () => null });
  const updates: string[] = [];
  let fail = (_: Binding) => false;
  const connect = (resume: Resume = ok) => new CodexDesk({
    inbox, binding: stored, resume,
    save(next) {
      if (fail(next)) throw new Error("disk full");
      stored = structuredClone(next);
    },
    publish() { updates.push(stored.receipt ? phase(stored.receipt) : "unrecorded"); },
  });
  return { inbox, connect, updates, get stored() { return stored; }, failWhen(fn: typeof fail) { fail = fn; } };
}

describe("dedicated foreground Codex desk", () => {
  test("persisted answer, connector pickup, new turn and matched final answer are distinct", async () => {
    const s = scenario();
    const desk = s.connect(async (thread, a, h) => {
      expect(s.stored.receipt?.receivedAt).toBeDefined();
      expect(s.stored.receipt?.resumedAt).toBeUndefined();
      expect(a.answers?.[0]?.label).toBe("乙");
      expect(thread.id).toBe(s.stored.id);
      expect(h.beforeStart()).toBe(s.stored.dispatchId!);
      expect(s.stored.receipt?.resumedAt).toBeUndefined();
      h.onStarted(thread.id, randomUUID());
      expect(s.stored.receipt?.resumedAt).toBeDefined();
      return "乙案を確認";
    });
    const ask = desk.connect();
    expect(s.inbox.card(ask.id)?.erabo?.requireExplicit).toBe(true);
    s.inbox.decide({ ...live(ask), direction: "left" });
    const row = inboxHistoryRecord(s.inbox.get(ask.id)!)!;
    expect(phase(desk.forHistory(row)!)).toBe("saved");
    await desk.settled();
    expect(s.updates).toEqual(["received", "resumed", "complete"]);
    expect(desk.forHistory(row)?.response).toBe("乙案を確認");
    expect(desk.forHistory({ ...row, answeredAt: row.answeredAt + 1 })).toBeUndefined();
    expect(() => s.inbox.decide({ ...live(ask), direction: "right" })).toThrow();
    desk.close();
    const again = s.connect(async () => { throw new Error("no extra turn"); });
    expect(again.connect().id).toBe(ask.id);
    await again.settled();
    expect(again.forHistory(row)?.response).toBe("乙案を確認");
    expect(s.updates).toHaveLength(3);
  });

  test("a matching display name and title, forged receipt and arbitrary thread fields have no authority", async () => {
    const s = scenario();
    const desk = s.connect();
    const own = desk.connect();
    const other = s.inbox.create({ ...q, agent: "Codex", session: own.session, threadId: s.stored.id, codexReceipt: { savedAt: 1 } }).ask;
    s.inbox.decide({ ...live(other), direction: "right" });
    expect(desk.forHistory(inboxHistoryRecord(s.inbox.get(other.id)!)!)).toBeUndefined();
    expect(s.inbox.cancel(own.id)?.status).toBe("cancelled");
    await desk.settled();
    expect(s.updates).toEqual([]);
    expect(s.stored.dispatchId).toBeUndefined();
  });

  test("a stored answer is recovered even when the notification had no listener", async () => {
    const s = scenario();
    const one = s.connect(), ask = one.connect();
    one.close();
    s.inbox.comment({ ...live(ask), chips: [], text: "保留します" });
    const again = s.connect(async (thread, r, hooks) => {
      expect(r.status).toBe("comment");
      expect(replyMessage(r)).toContain("保留します");
      expect(replyMessage(r)).toContain("no action was approved");
      return ok(thread, r, hooks);
    });
    expect(again.connect().id).toBe(ask.id);
    await again.settled();
    expect(s.stored.receipt?.completedAt).toBeDefined();
    expect(s.inbox.list("all")).toHaveLength(1);
  });

  test("a clarification is returned with its reason and no approval", async () => {
    const s = scenario();
    const desk = s.connect(async (thread, r, h) => {
      expect(r.clarify?.reason).toBe("context");
      expect(replyMessage(r)).toContain("Nothing was approved");
      return ok(thread, r, h);
    });
    const ask = desk.connect();
    s.inbox.clarify({ ...live(ask), reason: "context", unknownTerms: [] });
    await desk.settled();
    expect(s.stored.receipt?.completedAt).toBeDefined();
  });

  test("a graceful stop while reopening is recoverable without sending to the stopped client", async () => {
    const s = scenario();
    let closeDuringResume: () => void;
    const first = s.connect(async (_thread, _r, hooks) => {
      closeDuringResume();
      hooks.beforeStart();
      return "must not dispatch";
    });
    closeDuringResume = () => first.close();
    const ask = first.connect();
    s.inbox.decide({ ...live(ask), direction: "right" });
    await first.settled();
    expect(s.stored.dispatchId).toBeUndefined();
    expect(s.stored.receipt?.issue).toBe("unavailable");
    const next = s.connect();
    expect(next.connect().id).toBe(ask.id);
    await next.settled();
    expect(s.stored.receipt?.completedAt).toBeDefined();
  });

  test("partial or inconsistent dispatch records cannot be treated as safe to replay", () => {
    const b = { ...binding(), askId: "a".repeat(24) };
    const r = { savedAt: 1, receivedAt: 2 };
    expect(() => loadBinding({ ...b, receipt: { ...r, issue: "uncertain" } })).toThrow();
    expect(() => loadBinding({ ...b, receipt: { ...r, issue: "interrupted" } })).toThrow();
    expect(() => loadBinding({ ...b, receipt: { ...r, response: "no turn" } })).toThrow();
    expect(() => loadBinding({ ...b, dispatchId: randomUUID(), receipt: { ...r, issue: "unavailable" } })).toThrow();
    expect(() => loadBinding({ ...b, receipt: { ...r, resumedAt: -1 } })).toThrow();
  });

  test("an inline free-text response is still a comment, not a selected option", () => {
    const text = replyMessage({ answeredAt: 1, status: "answered", summary: "no choice", answers: [
      { q: 0, option: null, prompt: "Which?", kind: "comment", via: "comment", label: "説明して", comment: "説明して" },
    ] });
    expect(text).toContain("no action was approved");
    expect(text).toContain("説明して");
    expect(() => replyMessage({ answeredAt: 1, status: "cancelled", summary: "" })).toThrow();
  });

  test("a pre-dispatch failure keeps the answer for a deliberate reconnect", async () => {
    const s = scenario();
    const one = s.connect(async () => { throw new Error("raw private details"); });
    const ask = one.connect();
    s.inbox.decide({ ...live(ask), direction: "left" });
    await one.settled();
    expect(s.stored.receipt?.issue).toBe("unavailable");
    expect(JSON.stringify(s.stored)).not.toContain("raw private details");
    const picked = s.stored.receipt?.receivedAt;
    one.close();
    const two = s.connect();
    expect(two.connect().resolution?.answers?.[0]?.label).toBe("乙");
    await two.settled();
    expect(s.stored.receipt?.completedAt).toBeDefined();
    expect(s.stored.receipt?.receivedAt).toBe(picked);
    expect(s.stored.receipt?.issue).toBeUndefined();
  });

  for (const when of ["before", "requested", "started", "wrong-thread", "missing-start"] as const) {
    test("do not replay a changed or uncertain turn at " + when, async () => {
      const s = scenario();
      const one = s.connect(async (thread, _a, h) => {
        if (when === "before") throw new ConversationChanged();
        h.beforeStart();
        if (when === "started") h.onStarted(thread.id, randomUUID());
        if (when === "wrong-thread") h.onStarted(randomUUID(), randomUUID());
        if (when === "missing-start") return "unverified";
        throw new Error("interrupted");
      });
      const ask = one.connect();
      s.inbox.decide({ ...live(ask), direction: "right" });
      await one.settled();
      const issue = when === "before" ? "changed" : when === "started" ? "interrupted" : "uncertain";
      expect(s.stored.receipt?.issue).toBe(issue);
      expect(!!s.stored.receipt?.resumedAt).toBe(when === "started");
      expect(s.stored.receipt?.completedAt).toBeUndefined();
      one.close();
      let calls = 0;
      const again = s.connect(async () => { ++calls; return ""; });
      expect(again.connect().status).toBe("answered");
      await again.settled();
      expect(calls).toBe(0);
    });
  }

  for (const beforeDispatch of [false, true]) {
    test("receipt write failure cannot lose the answer or send without a durable fence: " + beforeDispatch, async () => {
      const s = scenario();
      let sent = 0;
      const desk = s.connect(async (_thread, _answer, h) => {
        h.beforeStart();
        sent++;
        return "";
      });
      const ask = desk.connect();
      s.failWhen(b => beforeDispatch ? !!b.dispatchId : !!b.receipt);
      s.inbox.decide({ ...live(ask), direction: "right" });
      await desk.settled();
      const row = inboxHistoryRecord(s.inbox.get(ask.id)!)!;
      expect(row.summary).toContain("甲");
      expect(desk.forHistory(row)?.issue).toBe("storage");
      expect(sent).toBe(0);
    });
  }

  test("abrupt stop between request and next state never sends a second turn", async () => {
    const s = scenario();
    const desk = s.connect();
    const ask = desk.connect();
    s.failWhen(b => !!b.resumedTurn);
    s.inbox.decide({ ...live(ask), direction: "right" });
    await desk.settled();
    expect(s.stored.dispatchId).toBeDefined();
    expect(s.stored.receipt?.resumedAt).toBeUndefined();
    desk.close();
    s.failWhen(() => false);
    const again = s.connect();
    again.connect();
    await again.settled();
    expect(s.stored.receipt?.issue).toBe("uncertain");
    expect(s.stored.receipt?.completedAt).toBeUndefined();
  });

  test("reject invalid or swapped bindings and drop link, command and media fields", () => {
    expect(() => parseQuestion({ ...q, options: [q.options[1]] })).toThrow();
    expect(() => parseQuestion({ ...q, options: [q.options[1], q.options[1]] })).toThrow();
    expect(() => loadBinding({ ...binding(), askId: "abc" })).toThrow();
    expect(parseQuestion({ ...q, media: [{ path: "/never" }], command: "never" })).toEqual(q);
    const s = scenario();
    const d = s.connect();
    d.connect(); d.close();
    s.stored.key = randomUUID();
    expect(() => s.connect().connect()).toThrow();
    expect(s.inbox.pendingCount).toBe(1);
  });
});

describe("Codex app server contract without a real session", () => {
  const answer: InboxResolution = { status: "answered", summary: "甲", answeredAt: 100 };
  for (const condition of ["match", "fork", "busy", "newer", "bad-cwd", "wrong-id", "writable", "interrupted"] as const) {
    test(condition, async () => {
      const seed = binding();
      const dir = realpathSync(import.meta.dir);
      const turnId = randomUUID();
      let started = false, closed = false, called = false, resumed = false;
      const thread = { id: condition === "fork" ? randomUUID() : seed.id, cwd: condition === "bad-cwd" ? "/" : dir,
        turns: [{ id: seed.firstTurn, status: "completed" }], status: { type: condition === "busy" ? "active" : "idle" } };
      if (condition === "newer") thread.turns.push({ id: randomUUID(), status: "completed" });
      const server: AppServer = {
        async call<T>(method: string) {
          if (method === "initialize") return {} as T;
          if (method === "thread/read") return { thread: !called ? thread : { ...thread,
            turns: [...thread.turns, { id: turnId, status: "completed", items: [{ type: "agentMessage", text: "OK" }] }] } } as T;
          if (method === "thread/resume") {
            resumed = true;
            return { cwd: dir, thread: { ...thread, id: condition === "wrong-id" ? randomUUID() : thread.id },
              sandbox: { type: condition === "writable" ? "workspaceWrite" : "readOnly" }, approvalPolicy: "never" } as T;
          }
          if (method === "turn/start") { called = true; return { turn: { id: turnId } } as T; }
          throw new Error("unexpected method");
        },
        async nextTurn(tid, id, method) {
          expect(tid).toBe(seed.id); expect(id).toBe(turnId);
          return { id, status: method === "turn/started" ? "inProgress" : condition === "interrupted" ? "interrupted" : "completed" };
        },
        async close() { closed = true; },
      };
      const conn = new CodexConnection(dir, () => server);
      const result = conn.resume(seed, answer, { beforeStart: randomUUID, onStarted() { started = true; } });
      if (condition === "match") expect(await result).toBe("OK");
      else await expect(result).rejects.toThrow();
      expect(closed).toBe(true);
      expect(started).toBe(condition === "match" || condition === "interrupted");
      expect(called).toBe(started);
      if (["fork","busy","bad-cwd","newer"].includes(condition)) expect(resumed).toBe(false);
    });
  }
});

test("history and summary only expose the bound receipt and no thread or storage data", async () => {
  let desk: CodexDesk;
  const app = createApp({
    providers: "inbox", inboxToken: "test-only-".repeat(6), liveEnabled: true, demoMode: false, demoShareEnabled: false,
    historyStorePath: null, inboxStorePath: null, lexiconPath: null, allowedHosts: buildAllowedHosts(""),
    codexReceipt: item => desk.forHistory(item),
  });
  const state = binding();
  desk = new CodexDesk({ inbox: app.inbox!, binding: state, resume: ok, publish() {}, save() {} });
  const a = desk.connect();
  const origin = "http://127.0.0.1:4177";
  const api = (path: string) => app.fetch(new Request(origin + path, { headers: { host: "127.0.0.1:4177" } }));
  const answer = await app.fetch(new Request(origin + "/api/decide", {
    method: "POST", headers: { host: "127.0.0.1:4177", origin, "content-type": "application/json", "x-swipedeck-token": app.token },
    body: JSON.stringify({ ...live(a), direction: "left" }),
  }));
  expect(await answer.json()).toMatchObject({ ok: true, sent: true, awaitingReceipt: true });
  await desk.settled();
  const history = await (await api("/api/history")).text(), summary = await (await api("/api/summary")).text();
  for (const body of [history, summary]) {
    expect(body).toContain("回答を受領");
    expect(body).not.toContain(state.id);
    expect(body).not.toContain(state.firstTurn);
    expect(body).not.toContain(state.key);
    expect(body).not.toContain("dispatchId");
  }
  app.inbox!.create({ ...q, title: "別件", agent: "Codex", codexReceipt: { response: "false receipt" } });
  expect(await (await api("/api/queue")).text()).not.toContain("false receipt");
  desk.close(); app.inbox?.dispose();
});
