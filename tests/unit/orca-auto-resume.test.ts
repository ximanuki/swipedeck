// Orca's automatic resume prompt (sent after a usage limit resets) is nobody's words: the chat's
// "recent conversation" preview shows the real prompt before it plus one muted line, never the
// English text. Only the exact text counts, and never when the owner sent it from SWIPEDECK.
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { EN, JA } from "../../src/client/i18n";
import { createApp } from "../../src/server";
import type { RawAgentReadEntry } from "../../src/server/agent-channels";
import { BotAvatars } from "../../src/server/bot-avatars";
import type { RunResult } from "../../src/server/orca-adapter";
import { isOrcaResumePrompt, ORCA_RESUME_PROMPT, recentAskedView, type AgentThread } from "../../src/shared/agent-chat";

function harness(chat: { lastAsked: string; lastSaid: string }, entries: RawAgentReadEntry[]) {
  const ok = (result: unknown): RunResult => ({ code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: "" });
  const reads: string[] = [];
  const sent: string[] = [];
  const chats = [{ id: "chat-home", title: "Home", home: true, lastActivityAt: Date.now(), ...chat }];
  const app = createApp({
    demoMode: false, liveEnabled: true, demoShareEnabled: false, providers: "all", publicUrl: null,
    allowedHosts: ["127.0.0.1"], lexiconPath: null, historyStorePath: null, inboxStorePath: null,
    inboxToken: randomUUID(), botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
    mediaPolicy: { roots: [], denied: [] },
    runner: async (args) => {
      switch (args.slice(0, 2).join(" ")) {
        case "bot list": return ok({ bots: [{ id: "bot-1", name: "Studio", paused: false }] });
        case "bot chats": return ok({ bot: "Studio", chats });
        case "bot item": return ok({ items: [], counts: {} });
        case "agent read":
          reads.push(args[2]!);
          return ok({ orcaSessionId: args[2], kind: "chat", state: "done", entries });
        case "agent send": {
          const text = (args.find((a) => a.startsWith("--text=")) ?? "").slice("--text=".length);
          sent.push(text);
          chats[0]!.lastAsked = text;
          chats[0]!.lastActivityAt = Date.now();
          entries.push({ kind: "message", role: "user", text });
          return ok({ status: "accepted", receipt: { requestId: randomUUID(), delivery: "admitted_submitted" } });
        }
        default: throw new Error("unexpected CLI: " + args.join(" "));
      }
    },
  });
  const post = async (path: string, body: unknown) => {
    const res = await app.fetch(new Request("http://127.0.0.1" + path, {
      method: "POST",
      headers: { host: "127.0.0.1", origin: "http://127.0.0.1", "content-type": "application/json", "x-swipedeck-token": app.token },
      body: JSON.stringify(body),
    }));
    return (await res.json()) as any;
  };
  return { post, reads, sent };
}

describe("isOrcaResumePrompt", () => {
  test("only Orca's exact text (surrounding whitespace aside)", () => {
    expect(isOrcaResumePrompt(ORCA_RESUME_PROMPT)).toBe(true);
    expect(isOrcaResumePrompt("  " + ORCA_RESUME_PROMPT + "\r\n")).toBe(true);
    for (const near of [
      "Continue where you left off.",
      ORCA_RESUME_PROMPT + " Also fix the table.",
      "Please: " + ORCA_RESUME_PROMPT,
      ORCA_RESUME_PROMPT.toLowerCase(),
      ORCA_RESUME_PROMPT.replace("subagents.", "subagents"),
      "続きから再開して",
      "",
    ]) expect(isOrcaResumePrompt(near)).toBe(false);
    expect(isOrcaResumePrompt(undefined)).toBe(false);
  });
});

describe("recent preview after Orca's automatic resume (server)", () => {
  test("the resume is replaced: the real prompt before it is shown, with a muted marker", async () => {
    const h = harness({ lastAsked: ORCA_RESUME_PROMPT, lastSaid: "続きの作業を進めています。" }, [
      { kind: "message", role: "user", text: "表の見た目を直して" },
      { kind: "message", role: "assistant", text: "直します。" },
      { kind: "message", role: "user", text: "──── From: worker (status) ────\n報告" },
      { kind: "message", role: "user", text: ORCA_RESUME_PROMPT },
    ]);
    const thread = (await h.post("/api/agent/thread", { agent: "Studio" })) as AgentThread;
    expect(thread.recent).toMatchObject({ asked: "表の見た目を直して", said: "続きの作業を進めています。", auto: "resume" });
    expect(JSON.stringify(thread)).not.toContain("Continue where you left off");
    // One read for the resume, one for the reply's whole text (looked up once per reply).
    expect(h.reads).toEqual(["chat-home", "chat-home"]);
  });

  test("an empty journal still hides the English text and keeps the marker", async () => {
    const h = harness({ lastAsked: ORCA_RESUME_PROMPT, lastSaid: "" }, []);
    const thread = (await h.post("/api/agent/thread", { agent: "Studio" })) as AgentThread;
    expect(thread.recent?.auto).toBe("resume");
    expect(thread.recent?.asked).toBeUndefined();
    expect(JSON.stringify(thread)).not.toContain("Continue where you left off");
  });

  test("a similar prompt is shown as written, with no resume lookup and no marker", async () => {
    const h = harness({ lastAsked: "Continue where you left off, please.", lastSaid: "はい" }, []);
    const thread = (await h.post("/api/agent/thread", { agent: "Studio" })) as AgentThread;
    expect(thread.recent).toMatchObject({ asked: "Continue where you left off, please.", said: "はい" });
    expect(thread.recent?.auto).toBeUndefined();
    // The one read looks up the reply's whole text ("はい" is in no journal here), never the resume.
    expect(h.reads).toEqual(["chat-home"]);
    await h.post("/api/agent/thread", { agent: "Studio" });
    expect(h.reads).toEqual(["chat-home"]);
  });

  test("the owner sending the exact sentence from SWIPEDECK keeps it as their own message", async () => {
    const h = harness({ lastAsked: "", lastSaid: "" }, []);
    const first = (await h.post("/api/agent/thread", { agent: "Studio" })) as AgentThread;
    const receipt = await h.post("/api/agent/message", {
      agent: "Studio", channel: first.selected, text: ORCA_RESUME_PROMPT, requestId: randomUUID(), confirmSend: true,
    });
    expect(receipt.message?.text).toBe(ORCA_RESUME_PROMPT);
    expect(h.sent).toEqual([ORCA_RESUME_PROMPT]);
    const thread = (await h.post("/api/agent/thread", { agent: "Studio", channel: first.selected })) as AgentThread;
    expect(thread.messages.map((m) => [m.role, m.text])).toContainEqual(["owner", ORCA_RESUME_PROMPT]);
    expect(thread.recent?.auto).toBeUndefined();
  });
});

describe("recent preview after Orca's automatic resume (client view)", () => {
  test("the resume text never shows; the muted line does", () => {
    expect(recentAskedView({ asked: ORCA_RESUME_PROMPT }, [])).toEqual({ asked: null, autoResume: true });
    expect(recentAskedView({ asked: "表を直して", auto: "resume" }, [])).toEqual({ asked: "表を直して", autoResume: true });
    expect(recentAskedView({ auto: "resume" }, [])).toEqual({ asked: null, autoResume: true });
  });

  test("the owner's own words, and similar text, are never replaced", () => {
    // Sent from SWIPEDECK: it is a bubble already, so the preview adds nothing and no marker.
    expect(recentAskedView({ asked: ORCA_RESUME_PROMPT }, [{ text: ORCA_RESUME_PROMPT }])).toEqual({ asked: null, autoResume: false });
    for (const asked of ["Continue where you left off, please.", ORCA_RESUME_PROMPT + " 表も", "続きをお願いします"]) {
      expect(recentAskedView({ asked }, [])).toEqual({ asked, autoResume: false });
    }
    expect(recentAskedView({ asked: "──── From: worker ────" }, [])).toEqual({ asked: null, autoResume: false });
  });

  test("the muted line is translated", () => {
    expect(JA["chat.autoResume"]).toBe("利用上限が戻ったので自動で再開しました");
    expect(EN["chat.autoResume"]).toBe("The usage limit reset, so the chat resumed automatically");
  });
});
