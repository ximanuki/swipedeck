#!/usr/bin/env bun
// Fake Orca CLI for E2E tests. It NEVER talks to real bots.
// Every invocation is appended to the fixture's orca.log as one JSON line ({ argv, body? }).
// `orchestration send` copies the --body-file content into the log so tests can assert on it.

import { appendFileSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const [dir, ...argv] = process.argv.slice(2);
if (!dir || !isAbsolute(dir)) throw new Error("Missing mobile fixture directory");
const log = join(dir, "orca.log");
const media = join(dir, "cut09-compare.png");
// A valid attachment from an earlier ask cycle (before the owner's reply): never on the card.
const oldMedia = join(dir, "cut08-history.png");

function record(extra: Record<string, unknown> = {}): void {
  appendFileSync(log, JSON.stringify({ argv, at: Date.now(), ...extra }) + "\n");
}

function out(result: unknown): never {
  process.stdout.write(JSON.stringify({ id: "fake", ok: true, result }));
  process.exit(0);
}

const cmd = argv.filter((a) => !a.startsWith("--")).slice(0, 3).join(" ");
const flag = (name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const ITEM = {
  number: 501,
  owner: { botId: "fb1", name: "BuildBot" },
  title: "LIVE テスト: Cut 09 横長の比較",
  // Written when the item was opened: stale. The card's 原文 must show the active ask instead.
  description: "STALE 説明: item を作った時のメモ（もう古い）",
  doneMeans: "Cut 09 の案が決まる",
  status: "needs_you",
  chat: { id: "c1", kind: "home", title: "Home" },
  question: {
    eventId: "e900",
    text: "Cut 09 の 2 案を比べました。比較表はhttps://example.com/cut09/compareにあります。",
    gist: "Cut 09 の 2 案を比べました。",
    decisions: [
      {
        question: "Cut 09 はどちらで進めますか？",
        replies: [
          { label: "案B（寄り）", recommended: false },
          { label: "案A（引き）", detail: "背景の情報量を優先", recommended: true },
          { label: "両方やり直す", recommended: false },
        ],
      },
    ],
  },
  links: [{ kind: "url", ref: "https://example.com/cut09", title: "cut09" }],
};

if (cmd === "bot list") {
  record();
  out({
    bots: [
      { id: "fb1", name: "BuildBot", paused: false, chats: { count: 3 } },
      { id: "fb2", name: "ReleaseBot", paused: false, chats: { count: 2 } },
    ],
  });
}
if (cmd === "bot item list") {
  record();
  const bot = flag("--bot");
  if (bot === "BuildBot") out({ botName: "BuildBot", items: [ITEM], counts: { needs_you: 1, in_progress: 0 } });
  out({ botName: bot, items: [], counts: { in_progress: 1 } });
}
// The active ask: the same question as ITEM.question, posted as an ask event (context = its text).
const ASK_EVENT = {
  id: "e900",
  kind: "commented",
  actor: { kind: "bot", botId: "fb1" },
  data: {
    text: ITEM.question.text,
    ask: {
      context: ITEM.question.text,
      questions: [
        {
          prompt: ITEM.question.decisions[0]!.question,
          options: ITEM.question.decisions[0]!.replies.map((r) => ({ label: r.label, ...(r.detail ? { detail: r.detail } : {}) })),
          recommended: 1,
        },
      ],
    },
  },
};

if (cmd === "bot item show") {
  record();
  // Two pages, like Orca's nextCursor paging: the current turn's media and the ask are on page 2,
  // so a client that ignores nextCursor shows neither.
  if (flag("--after") === "fake-page-2") {
    out({
      item: ITEM,
      events: [{ id: "e899", kind: "commented", data: { images: [{ path: media, name: "cut09-compare.png", bytes: 1 }] } }, ASK_EVENT],
      nextCursor: null,
    });
  }
  out({
    item: ITEM,
    // Oldest first, like Orca. The current turn starts after the owner's reply (e891).
    events: [
      { id: "e890", kind: "commented", actor: { kind: "bot", botId: "fb1" }, data: { images: [{ path: oldMedia, name: "cut08-history.png", bytes: 1 }] } },
      { id: "e891", kind: "commented", actor: { kind: "owner" }, data: { text: "Cut 08 は OK。次は Cut 09 を見せて" } },
      { id: "e897", kind: "commented", data: { files: [{ path: "/etc/../etc/passwd", name: "passwd" }] } },
      { id: "e898", kind: "commented", data: { images: [{ path: join(dirname(dir), ".ssh", "id_ed25519"), name: "key.png" }] } },
    ],
    nextCursor: "fake-page-2",
  });
}
if (argv[0] === "orchestration" && argv[1] === "send") {
  const file = flag("--body-file");
  let body = "";
  let mode = 0;
  if (file) {
    body = readFileSync(file, "utf8");
    mode = statSync(file).mode & 0o777;
  }
  record({ body, mode });
  process.stdout.write(JSON.stringify({ ok: true, result: { sent: true } }));
  process.exit(0);
}
record({ unknown: true });
process.stderr.write(`fake-orca: unknown command ${argv.join(" ")}\n`);
process.exit(2);
