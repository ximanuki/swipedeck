import { expect, test } from "bun:test";
import { bind, CodexDesk } from "../../src/server/codex/desk";
import { GenericInbox } from "../../src/server/inbox";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import { formatDecisionMessage, formatClarifyMessage, formatCommentMessage } from "../../src/server/card-core";
import { formatGateBounceMessage } from "../../src/server/question-gate";
import { extractAgentTurns, isOrcaMailHeader } from "../../src/server/agent-channels";
import { isMailHeaderPreview } from "../../src/shared/agent-chat";

for (const sender of ["SWIPEDECK", "swipeduck", "SwipeDuck"]) {
  test(sender + " is a header only at the start, and a quoted header stays user text", () => {
    const header = "──── From: " + sender + " (handoff) ────\nSubject: 回答";
    const quote = "Owner note\n> " + header;
    for (const check of [isOrcaMailHeader, isMailHeaderPreview]) {
      expect(check(header)).toBe(true);
      expect(check(quote)).toBe(false);
    }
    const turns = extractAgentTurns([
      { kind: "message", role: "user", text: quote },
      { kind: "message", role: "assistant", text: "reply" },
      { kind: "message", role: "user", text: header },
      { kind: "message", role: "assistant", text: "report" },
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.assistantTexts).toEqual(["reply"]);
    expect(turns[0]!.followUpTexts).toEqual(["report"]);
  });
}

for (const sender of ["swipeduck", "swipedeck", "team-bridge"]) test(sender + " subjects keep v1 wire format", () => {
  const saved = process.env.SWIPEDUCK_ORCA_FROM;
  try {
    process.env.SWIPEDUCK_ORCA_FROM = sender;
    const card = buildSandboxDeck().find(c => c.id === "sandbox:release-93-v2")!;
    const gate = formatGateBounceMessage(card, [{ rule: "options_without_outcomes", questions: [0] }], []);
    const messages = [
      formatDecisionMessage(card, "right"),
      formatClarifyMessage(card, { reason: "term", unknownTerms: ["example"], note: "" }),
      formatCommentMessage(card, "hello", [], { questionContext: { index: 0, total: 2, prompt: "one" } }),
      gate,
    ];
    for (const { subject, body } of messages) {
      expect(subject).toStartWith(sender === "swipedeck" ? "SWIPEDECK " : "SWIPEDUCK ");
      const lines = body.trimEnd().split("\n");
      expect(lines.filter(l => /^swipe(?:duck|deck): /.test(l))).toEqual([lines.at(-1)!]);
      expect(lines.at(-1)).toStartWith("swipedeck: ");
      expect(JSON.parse(lines.at(-1)!.slice("swipedeck: ".length)).v).toBe(1);
    }
    expect(gate.body).toContain("needs-you");
    expect(gate.body).not.toContain("--status in-progress");
    expect(formatCommentMessage(card, "hello", []).body).not.toMatch(/^swipe(?:duck|deck): /m);
  } finally {
    if (saved === undefined) delete process.env.SWIPEDUCK_ORCA_FROM;
    else process.env.SWIPEDUCK_ORCA_FROM = saved;
  }
});

test("a saved Codex binding resumes its legacy session without making a second ask", () => {
  const inbox = new GenericInbox({ storePath: null, register: () => null });
  const question = { title: "Color", question: "Pick one", context: "Header",
    options: [{ label: "Red", detail: "Warm" }, { label: "Blue", detail: "Cool" }] };
  const binding = bind({ id: crypto.randomUUID(), firstTurn: crypto.randomUUID() }, question);
  const old = inbox.create({ ...question, agent: "Codex", session: "SwipeDeck 専用", idempotencyKey: binding.key }).ask;
  const desk = new CodexDesk({ inbox, binding: { ...binding, askId: old.id }, save() {}, publish() {},
    resume: async () => { throw Error("unexpected resume"); } });
  try {
    expect(desk.connect().id).toBe(old.id);
  } finally {
    desk.close();
  }
});
