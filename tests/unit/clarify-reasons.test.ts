// "分からん" with several reasons: what the server accepts, what the agent is told, and what older readers still get.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkClarify, formatClarifyMessage, SUBJECT_MAX, type DispatchError } from "../../src/server/card-core";
import { clarifySummary, HISTORY_SUMMARY_MAX } from "../../src/server/history";
import { createApp } from "../../src/server/index";
import { buildSandboxDeck } from "../../src/server/sandbox-deck";
import { EN, JA } from "../../src/client/i18n";
import { icons } from "../../src/client/icons";
import { CLARIFY_GROUPS, CLARIFY_REASON_IDS, CLARIFY_TABLE, clarifyRow, type ClarifyReasonId } from "../../src/shared/clarify-reasons";
import { CLARIFY_VISUAL_TEXT, clarifySteps, legacyReason, reasonTitles, shortTitle } from "../../src/shared/clarify";
import { CLARIFY_REASONS, CLARIFY_VISUAL_STYLES, type ClarifyLang, type ClarifyPayload } from "../../src/shared/types";

type Json = Record<string, any>;
type Wording = (typeof CLARIFY_TABLE)[number][ClarifyLang];
const read = (path: string) => readFileSync(join(import.meta.dir, "../..", path), "utf8");
const base: ClarifyPayload = { cardId: "orca:BuildBot:7", botName: "BuildBot", itemNumber: 7, mode: "live", confirmLive: true, reason: "context" };
const check = (p: Record<string, unknown>) => checkClarify({ ...base, ...p } as ClarifyPayload);
const code = (p: Record<string, unknown>) => {
  try {
    check(p);
  } catch (e) {
    return (e as DispatchError).code;
  }
  return "ok";
};
const card = () => ({ ...buildSandboxDeck()[0]!, itemNumber: 93, eventId: "e1591" });
const message = (p: Record<string, unknown>, audience?: "agent") => formatClarifyMessage(card(), check(p), audience ? { audience } : {});
const machine = (body: string) => JSON.parse(body.trim().split("\n").at(-1)!.slice("swipedeck: ".length)) as Json;
const LANGS: ClarifyLang[] = ["ja", "en"];

describe("the table of reasons", () => {
  test("every reason is complete, in both languages, and no two say the same", () => {
    for (const lang of LANGS) {
      for (const pick of [(w: Wording) => w.title, (w: Wording) => w.hint, (w: Wording) => w.step, (w: Wording) => w.show.title, (w: Wording) => w.show.hint, (w: Wording) => w.show.action]) {
        const texts = CLARIFY_TABLE.map((row) => pick(row[lang]));
        for (const text of texts) expect(text).toMatch(/\S/);
        expect(new Set(texts).size).toBe(CLARIFY_TABLE.length);
      }
      for (const group of CLARIFY_GROUPS) for (const text of Object.values(group[lang])) expect(text).toMatch(/\S/);
    }
    expect(new Set(CLARIFY_REASON_IDS).size).toBe(CLARIFY_TABLE.length);
    for (const row of CLARIFY_TABLE) expect(Object.keys(icons)).toContain(row.icon);
  });

  test("groups are used, in order, and never split up", () => {
    const seen = CLARIFY_TABLE.map((row) => row.group).filter((g, i, all) => g !== all[i - 1]);
    expect(seen).toEqual(CLARIFY_GROUPS.map((g) => g.id));
  });

  test("an original value that is still a reason stands for itself", () => {
    for (const row of CLARIFY_TABLE) if ((CLARIFY_REASONS as readonly string[]).includes(row.id)) expect(row.legacy as string).toBe(row.id);
  });

  test("the docs name every reason", () => {
    const rows = [...read("docs/ASKING.md").matchAll(/^\| `(\w+)` \| ([^|]+) \|/gm)].map((m) => [m[1], m[2]!.trim()]);
    const table = CLARIFY_TABLE.map((row) => [row.id, row.ja.title]);
    expect(rows.filter(([id]) => CLARIFY_REASON_IDS.some((r) => r === id))).toEqual(table);
    for (const doc of ["docs/INTEGRATIONS.md", "docs/REFERENCE.md"]) for (const id of CLARIFY_REASON_IDS) expect(read(doc)).toContain(`\`${id}\``);
  });

  test("ways to show it: complete, and the screen uses the same names", () => {
    for (const [lang, words] of [["ja", JA], ["en", EN]] as const) {
      expect(Object.keys(CLARIFY_VISUAL_TEXT[lang])).toEqual([...CLARIFY_VISUAL_STYLES]);
      const text = words as Record<string, string>;
      for (const style of CLARIFY_VISUAL_STYLES) {
        expect(CLARIFY_VISUAL_TEXT[lang][style].step).toMatch(/\S/);
        expect(text[`clarify.visual.${style}.name`]).toBe(CLARIFY_VISUAL_TEXT[lang][style].name);
        expect(text[`clarify.visual.${style}.note`]).toMatch(/\S/);
        if (style !== "auto") expect(text[`clarify.visual.${style}.hint`]).toMatch(/\S/);
      }
    }
  });
});

describe("what the server accepts", () => {
  test("the old form (reason only) still passes and reads as one reason", () => {
    for (const reason of CLARIFY_REASONS) {
      const r = check({ reason, note: "why?" });
      expect(r).toEqual({ reason, reasons: [reason], ...(reason === "visual" ? { visualStyle: "auto" } : {}), lang: "ja", unknownTerms: [], note: "why?" });
    }
  });

  test("reasons: screen order, no repeats, at least one, known ids only", () => {
    expect(check({ reasons: ["split", "visual", "split", "term"], note: "x" }).reasons).toEqual(["term", "visual", "split"]);
    expect(check({ reasons: [...CLARIFY_REASON_IDS].reverse() }).reasons).toEqual([...CLARIFY_REASON_IDS]);
    const bad = [[], [...CLARIFY_REASON_IDS, "term"], ["why"], ["visual", "why"], [["visual"]], [null], "visual", { 0: "visual", length: 1 }, null, 3, true];
    for (const reasons of bad) expect(code({ reasons })).toBe("bad_reason");
    expect(() => check({ reasons: [] })).toThrow(`reasons must be 1 to ${CLARIFY_TABLE.length} of ${CLARIFY_REASON_IDS.join(", ")}`);
    expect(code({ reason: "evidence" })).toBe("bad_reason");
    expect(code({ reason: "why", reasons: ["visual"] })).toBe("bad_reason");
  });

  test("visualStyle: default, dropped without visual, unknown refused", () => {
    expect(check({ reasons: ["visual"] }).visualStyle).toBe("auto");
    expect(check({ reasons: ["visual"], visualStyle: "video" }).visualStyle).toBe("video");
    expect(check({ reasons: ["dense"], visualStyle: "video" })).not.toHaveProperty("visualStyle");
    for (const visualStyle of ["hologram", "", null, 1, ["video"]]) {
      expect(code({ reasons: ["visual"], visualStyle })).toBe("bad_visual");
      expect(code({ reasons: ["dense"], visualStyle })).toBe("bad_visual");
    }
  });

  test("lang falls back to Japanese", () => {
    expect(check({ lang: "en" }).lang).toBe("en");
    for (const lang of [undefined, "fr", null, 1]) expect(check({ lang }).lang).toBe("ja");
  });

  test("only a lone `term` needs a word or a note", () => {
    expect(code({ reasons: ["term"] })).toBe("empty");
    expect(code({ reasons: ["term"], note: "全部" })).toBe("ok");
    expect(code({ reasons: ["term"], unknownTerms: ["npm"] })).toBe("ok");
    expect(code({ reasons: ["term", "dense"] })).toBe("ok");
  });
});

describe("the one old reason", () => {
  test("first old reason in screen order; term only with words; new ones map to the closest", () => {
    const cases: Array<[ClarifyReasonId[], boolean, string]> = [
      [["term"], false, "term"],
      [["term"], true, "term"],
      [["term", "consequence"], true, "term"],
      [["term", "consequence"], false, "consequence"],
      [["context", "visual"], false, "visual"],
      [["dense", "evidence", "consequence"], false, "consequence"],
      [["term", "evidence"], false, "consequence"],
      [["term", "split"], false, "context"],
      ...CLARIFY_TABLE.map((row): [ClarifyReasonId[], boolean, string] => [[row.id], true, row.legacy]),
      [["evidence", "split"], false, "consequence"],
      [["evidence", "dense"], false, "context"],
    ];
    for (const [reasons, words, want] of cases) expect([reasons, legacyReason(reasons, words)]).toEqual([reasons, want as never]);
  });

  test("the client's `reason` is not trusted, and what replaces it passes a server that knows only `reason`", () => {
    expect(check({ reason: "term", reasons: ["evidence"] }).reason).toBe("consequence");
    for (let bits = 1; bits < 1 << CLARIFY_REASON_IDS.length; bits++) {
      const reasons = CLARIFY_REASON_IDS.filter((_, i) => bits & (1 << i));
      for (const note of ["", "x"]) {
        if (reasons.length === 1 && reasons[0] === "term" && !note) continue;
        const { reason } = check({ reasons, note });
        expect(code({ reason, note })).toBe("ok");
      }
    }
  });
});

describe("the message the agent receives", () => {
  test("one reason: one numbered step", () => {
    const m = message({ reasons: ["evidence"] });
    expect(m.subject).toBe("SWIPEDECK 分からん #93: 調査・根拠が足りない");
    expect(m.body).toContain("分からない理由: 調査・根拠が足りない\nお願い: 次のとおり直して、問いを出し直してください。\n1. 一次情報と実測を調べ直し、出典と反論を添える。\n\n（SWIPEDECK から · 分からん）");
    expect(machine(m.body)).toEqual({ v: 1, item: 93, ask: "e1591", kind: "clarify", reason: "consequence", reasons: ["evidence"], unknownTerms: [], note: null });
  });

  test("three reasons, a style, words and a note", () => {
    const m = message({ reasons: ["consequence", "term", "visual"], visualStyle: "compare", unknownTerms: ["npm", "OIDC"], note: "別案を3つ" });
    expect(m.subject).toBe("SWIPEDECK 分からん #93: 言葉が難しい ほか2件");
    expect(m.body).toContain("分からない理由: 言葉が難しい、画面・図で見たい（比較画像）、選ぶと何が起きるか・推し1案\n分からなかった言葉: npm、OIDC\n");
    expect(m.body).toContain("\n2. 実物を直接添付して出し直す（縮小の詰め込みはしない）。比較画像: 1 案 1 枚・原寸。\n3. 起きること・得失");
    expect(m.body).toContain("\nひとこと: 別案を3つ\n");
    expect(m.body).toContain("--comment 'SD分からん: 分からん（言葉が難しい ほか2件）'");
    expect(machine(m.body)).toMatchObject({ reason: "term", reasons: ["term", "visual", "consequence"], visualStyle: "compare", note: "別案を3つ" });
  });

  test("English, with the parts agents match on unchanged", () => {
    const m = message({ reasons: ["visual", "evidence"], visualStyle: "compare", lang: "en", unknownTerms: ["npm"], note: "include competitors" });
    expect(m.subject).toBe("SWIPEDECK 分からん #93: Show me +1");
    expect(m.body).toStartWith("The owner could not decide on #93 \"");
    expect(m.body).toContain("Reasons: Show me (Compare images), Not enough evidence\nWords not understood: npm\nPlease fix it as follows and ask again.\n1. Attach the real thing (never a shrunken collage). One full-size image per option.\n2. Recheck primary sources");
    expect(m.body).toContain("用語: npm = ");
    expect(m.body).toContain("\nNote: include competitors\n");
    expect(m.body).toContain("手順(未決定・言直): `orca bot item show 93`");
    expect(machine(m.body)).not.toHaveProperty("lang");
    for (const ja of ["オーナーは", "お願い", "辞書反映", "ひとこと"]) expect(m.body).not.toContain(ja);
  });

  test("any selection: only the picked steps, the machine line last, a subject within the limit", () => {
    for (const lang of LANGS) {
      for (let bits = 1; bits < 1 << CLARIFY_REASON_IDS.length; bits++) {
        const reasons = CLARIFY_REASON_IDS.filter((_, i) => bits & (1 << i));
        for (const audience of [undefined, "agent"] as const) {
          const { subject, body } = message({ reasons, lang, note: "x" }, audience);
          for (const id of CLARIFY_REASON_IDS) expect(body.includes(clarifyRow(id)[lang].step)).toBe(reasons.includes(id));
          expect(body.split("\n").filter((l) => /^\d+\. /.test(l))).toHaveLength(reasons.length);
          expect(body.trim().split("\n").at(-1)).toStartWith("swipedeck: {");
          expect(subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
          expect(subject).not.toContain("…");
        }
      }
    }
  });

  test("each way to show it sends its own sentence only", () => {
    for (const lang of LANGS) {
      for (const visualStyle of CLARIFY_VISUAL_STYLES) {
        const { body } = message({ reasons: ["visual"], visualStyle, lang });
        for (const s of CLARIFY_VISUAL_STYLES) expect(body.includes(CLARIFY_VISUAL_TEXT[lang][s].step)).toBe(s === visualStyle);
      }
    }
  });
});

describe("summaries", () => {
  test("history line, short title", () => {
    expect(clarifySummary(check({ reasons: ["term", "visual"], visualStyle: "compare", unknownTerms: ["npm", "OIDC"] }))).toBe("分からん: 言葉が難しい、画面・図で見たい（比較画像）（npm、OIDC）");
    expect(clarifySummary(check({ reasons: ["term", "visual"], unknownTerms: ["npm"], lang: "en" }))).toBe("Clarify: Hard words, Show me (npm)");
    expect(clarifySummary({ reason: "context", unknownTerms: [] })).toBe("分からん: 全体像・粒度が合わない");
    for (const lang of LANGS) expect(reasonTitles({ reason: "term", reasons: CLARIFY_REASON_IDS, visualStyle: "illustration", lang }).length).toBeLessThan(HISTORY_SUMMARY_MAX);
    expect(shortTitle(["dense"])).toBe("文字だらけで重い（3行＋比較表）");
    expect([shortTitle(["term", "split", "dense"]), shortTitle(["term", "split", "dense"], "en")]).toEqual(["言葉が難しい ほか2件", "Hard words +2"]);
  });

  test("over HTTP: inbox, small views, history and the log carry every reason", async () => {
    const logs: string[] = [];
    const token = "t".repeat(44);
    const app = createApp({ providers: "inbox", inboxToken: token, inboxStorePath: null, log: (m) => logs.push(m) });
    const origin = "http://127.0.0.1:4177";
    const call = async (path: string, body?: unknown) => {
      const headers = { host: "127.0.0.1:4177", origin, "content-type": "application/json", ...(path.startsWith("/api/inbox/") ? { authorization: `Bearer ${token}` } : { "x-swipedeck-token": app.token }) };
      const res = await app.fetch(new Request(origin + path, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
      return { status: res.status, json: (await res.json()) as Json };
    };
    const send = (extra: Json) => {
      const { ask } = app.inbox!.create({ agent: "Example", title: "認証方式", question: "OIDC にしますか？", options: [{ label: "する" }, { label: "しない" }] });
      return call("/api/clarify", { cardId: ask.cardId, botName: ask.agent, itemNumber: ask.itemNumber, mode: "live", confirmLive: true, reason: "visual", ...extra }).then((r) => ({ ...r, id: ask.id }));
    };
    const picked = { reasons: ["evidence", "visual"], visualStyle: "prototype", lang: "en" };
    const { status, id } = await send(picked);
    expect(status).toBe(200);
    const request = clarifySteps(check(picked)).map((s, i) => `${i + 1}. ${s}`).join("\n");
    const full = (await call(`/api/inbox/asks/${id}`)).json.ask.resolution.clarify;
    expect(full).toEqual({ reason: "visual", reasons: ["visual", "evidence"], visualStyle: "prototype", lang: "en", reasonText: "Show me (Prototype), Not enough evidence", request, unknownTerms: [], note: null });
    const small = { reason: "visual", reasons: ["visual", "evidence"], visualStyle: "prototype", request, unknownTerms: [], note: null };
    expect((await call(`/api/inbox/asks/${id}?view=minimal`)).json.ask.clarify).toEqual(small);
    const standard = JSON.stringify((await call(`/api/inbox/asks/${id}?view=standard`)).json);
    expect(standard).toContain(JSON.stringify(request));
    expect((await call("/api/history")).json.items[0].summary).toBe("Clarify: Show me (Prototype), Not enough evidence");
    expect(logs.some((l) => l.startsWith("[clarify]") && l.includes(" visual+evidence sent=true"))).toBe(true);

    const one = await send({ reasons: ["dense"] });
    expect((await call(`/api/inbox/asks/${one.id}`)).json.ask.resolution.clarify.request).toBe(clarifyRow("dense").ja.step);
    for (const [bad, want] of [[{ reasons: ["why"] }, "bad_reason"], [{ visualStyle: "hologram" }, "bad_visual"]] as const) {
      const r = await send(bad);
      expect([r.status, r.json.code, app.inbox!.get(r.id)!.status]).toEqual([400, want, "pending"]);
    }
  });
});
