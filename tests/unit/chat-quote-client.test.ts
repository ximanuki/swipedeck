// #414 quote reply: the optimistic store and the SWR cache keep the quote (F1, F3, F5).
import { describe, expect, test } from "bun:test";
import { AgentThreadCache } from "../../src/client/agent-thread-cache";
import { OptimisticChatStore } from "../../src/client/agent-optimistic";
import type { AgentThread, ChatQuote } from "../../src/shared/agent-chat";
import { makeChatQuote, restoredQuoteFor } from "../../src/shared/chat-quote";

const M1_TEXT = "LLM-Wikiの自動マージ設定、Forgeへ依頼済みです。";
const quoteOf = (text: string): ChatQuote => makeChatQuote({ id: "msg-00000001", role: "agent", at: 0, text });

describe("client state keeps the quote (F1, F3, F5)", () => {
  const quote = quoteOf(M1_TEXT);
  const payload = { agent: "Azara", channel: "c".repeat(32), text: "こっち優先で", requestId: "req-quote-01", confirmSend: true as const, quote };
  test("optimistic bubble shows the quote and keeps its own copy", () => {
    const store = new OptimisticChatStore({ now: () => 1000, revokeObjectUrl: () => {} });
    const entry = store.addSending({ channelKey: "k", payload });
    expect(entry.payload.quote).toEqual(quote);
    expect(entry.payload.quote).not.toBe(quote);
    const [m] = store.merge("k", []);
    expect(m!.quote).toEqual(quote);
    store.markUncertain("k", "req-quote-01");
    expect(store.merge("k", [])[0]!.quote).toEqual(quote);
  });
  test("removeMatchingFailed needs the same quote id", () => {
    const store = new OptimisticChatStore({ now: () => 1000, revokeObjectUrl: () => {} });
    store.addSending({ channelKey: "k", payload });
    store.markFailed("k", "req-quote-01", "bad_gateway");
    store.removeMatchingFailed("k", "こっち優先で", undefined);
    expect(store.entriesFor("k")).toHaveLength(1);
    store.removeMatchingFailed("k", "こっち優先で", undefined, "other-id-1");
    expect(store.entriesFor("k")).toHaveLength(1);
    store.removeMatchingFailed("k", "こっち優先で", undefined, quote.messageId);
    expect(store.entriesFor("k")).toHaveLength(0);
  });
  test("thread cache deep-clones the quote", () => {
    const cache = new AgentThreadCache();
    const thread: AgentThread = {
      ok: true, agent: "Azara", channels: [], selected: "s", history: [],
      messages: [{ id: "req-quote-01", role: "owner", text: "x", at: 1, status: "accepted", quote: { ...quote } }],
    };
    cache.set("live", { agent: "Azara", channel: "s" }, thread, 1);
    thread.messages[0]!.quote!.snippet = "mutated";
    const got = cache.get("live", { agent: "Azara", channel: "s" })!;
    expect(got.messages[0]!.quote).toEqual(quote);
    got.messages[0]!.quote!.snippet = "again";
    expect(cache.get("live", { agent: "Azara", channel: "s" })!.messages[0]!.quote).toEqual(quote);
  });
});

describe("restore draft mirrors the failed row's quote (eval P2-1)", () => {
  const quote = quoteOf(M1_TEXT);
  test("an unquoted failure restores no quote, so a reply target picked since is dropped", () => {
    expect(restoredQuoteFor({})).toBeUndefined();
    expect(restoredQuoteFor({ errorCode: "chat_rejected" })).toBeUndefined();
  });
  test("a quoted failure restores a copy of its own quote", () => {
    const got = restoredQuoteFor({ quote, errorCode: "chat_rejected" });
    expect(got).toEqual(quote);
    expect(got).not.toBe(quote);
  });
  test("a refused quote is never restored", () => {
    expect(restoredQuoteFor({ quote, errorCode: "quote_unavailable" })).toBeUndefined();
  });
});
