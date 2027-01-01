// A message that starts with "/" is a command for the agent, not for SwipeDuck: it has to arrive
// character for character, and typing its first "/" must not open the queue search.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createApp } from "../../src/server";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import type { AgentThread, ChatReceipt } from "../../src/shared/agent-chat";
import { installMiniDom, MiniElement, MiniEvent, type InstalledDom } from "./helpers/mini-dom";

const COMMANDS = ["/cmd", "/cmd arg1 arg2", "/status --all", "/cmd 日本語 \"two words\"\n/second line"];

function server() {
  const inboxToken = randomUUID() + randomUUID();
  const calls: string[][] = [];
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null, allowedHosts: ["127.0.0.1"],
    lexiconPath: null, historyStorePath: null, inboxStorePath: null, inboxToken, log: () => {},
    botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }), mediaPolicy: { roots: [], denied: [] },
    adapterOptions: { from: "test-sender" },
    runner: async (args) => {
      calls.push(args);
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [{ id: "forge-local", name: "Forge", paused: false }] });
        case "bot chats": return ok({ bot: "Forge", chats: [{ id: "home-chat", title: "Home", home: true }] });
        case "bot item": return ok({ items: [], counts: { needs_you: 0 } });
        case "agent read": return ok({ orcaSessionId: args[2], kind: "chat", entries: [] });
        case "agent send": return ok({ status: "accepted", receipt: { requestId: "r", delivery: "admitted_submitted" } });
        default: throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });
  const call = async (path: string, body: unknown, agent = false) => {
    const headers: Record<string, string> = { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json" };
    if (agent) headers.authorization = "Bearer " + inboxToken;
    else headers["x-swipedeck-token"] = app.token;
    const res = await app.fetch(new Request("http://127.0.0.1" + path, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, data: (await res.json()) as any };
  };
  return { app, calls, call };
}

describe("a slash command sent from a chat", () => {
  for (const text of COMMANDS) {
    test(`reaches an Orca chat unchanged: ${JSON.stringify(text)}`, async () => {
      const { app, calls, call } = server();
      const thread = (await call("/api/agent/thread", { agent: "Forge" })).data as AgentThread;
      const channel = thread.channels[0]!.key;
      const sent = await call("/api/agent/message", { agent: "Forge", channel, text, requestId: "req-slash-1", confirmSend: true });
      expect(sent.status).toBe(200);
      expect((sent.data as ChatReceipt).message.text).toBe(text);
      expect(calls.filter((a) => a[0] === "agent" && a[1] === "send")).toEqual([
        ["agent", "send", "--id", "home-chat", `--text=${text}`, "--json"],
      ]);
      app.inbox?.dispose();
    });

    test(`reaches an agent that polls unchanged: ${JSON.stringify(text)}`, async () => {
      const { app, calls, call } = server();
      const poll = () => call("/api/inbox/chat", { agent: "Muse", session: "デザイン", action: "poll", channelId: "channel-slash" }, true);
      expect((await poll()).status).toBe(200);
      const thread = (await call("/api/agent/thread", { agent: "Muse" })).data as AgentThread;
      const channel = thread.channels[0]!.key;
      const sent = await call("/api/agent/message", { agent: "Muse", channel, text, requestId: "req-slash-2", confirmSend: true });
      expect(sent.status).toBe(200);
      const received = (await poll()).data.messages as Array<{ text: string }>;
      expect(received.map((m) => m.text)).toEqual([text]);
      expect(calls.some((a) => a[0] === "agent" && a[1] === "send")).toBe(false);
      app.inbox?.dispose();
    });
  }
});

describe("the \"/\" key", () => {
  let dom: InstalledDom;
  let search: MiniElement;
  const saved = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");

  beforeAll(async () => {
    dom = installMiniDom();
    Object.assign(dom.document, { createDocumentFragment: () => dom.document.createElement("div") });
    Object.defineProperty(globalThis, "matchMedia", {
      configurable: true, writable: true, value: () => ({ matches: true, addEventListener() {} }),
    });
    const add = (tag: string, id: string, parent: MiniElement = dom.document.body) => {
      const el = dom.document.createElement(tag);
      el.id = id;
      parent.append(el);
      return el;
    };
    const app = add("div", "app");
    for (const id of ["ledbar", "arena", "card", "queueRail"]) add("div", id, app);
    for (const id of ["queueDialog", "pendingDialog", "designMenu", "themeEditor", "guideDialog", "agentDialog", "recoveryDialog"]) add("dialog", id);
    const panel = add("div", "navigator");
    search = Object.assign(add("input", "queueSearch", panel), { select() {} });
    for (const id of [
      "queueItems", "queueHits", "navCount", "openQueue", "navRefresh", "refreshQueue", "queueClose", "pendingClose", "pendingMore",
      "pendingItems", "undoLabel", "desktopHistory", "mobileHistory", "navAgents", "showDesign",
    ]) add("div", id);

    const { initNavigator } = await import("../../src/client/navigator");
    initNavigator({
      state: { cards: [], snoozedIds: new Set(), unsnoozed: () => [], current: () => undefined },
      pending: { all: () => [], pendingCount: () => 0 },
      blocked: () => false, pick: () => true, undo() {}, history() {},
    } as unknown as Parameters<typeof initNavigator>[0]);
  });

  afterAll(() => {
    dom.restore();
    if (saved) Object.defineProperty(globalThis, "matchMedia", saved);
    else delete (globalThis as Record<string, unknown>).matchMedia;
  });

  function press(target: MiniElement): { taken: boolean; searching: boolean } {
    search.blur();
    const event = new MiniEvent("keydown", { key: "/" });
    event.target = target;
    dom.document.dispatchEvent(event);
    return { taken: event.defaultPrevented, searching: search.focused };
  }

  test("opens the search from the deck itself", () => {
    expect(press(dom.document.body)).toEqual({ taken: true, searching: true });
  });

  test("is left alone in a textarea", () => {
    const box = dom.document.createElement("textarea");
    dom.document.body.append(box);
    expect(press(box)).toEqual({ taken: false, searching: false });
  });

  test("is left alone anywhere in a dialog", () => {
    const button = dom.document.createElement("button");
    dom.document.getElementById("agentDialog")!.append(button);
    expect(press(button)).toEqual({ taken: false, searching: false });
  });
});
