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
import { CLARIFY_ACCEPTED_IDS, CLARIFY_GROUPS, CLARIFY_KNOWN_IDS, CLARIFY_REASON_IDS, CLARIFY_ROWS, clarifyRow, type ClarifyReasonId, type ClarifyRow } from "../../src/shared/clarify-reasons";
import { clarifySteps, CLARIFY_VISUAL_TEXT, clarifyRequestText, legacyReason, reasonTitles, shortTitle } from "../../src/shared/clarify";
import { CLARIFY_REASONS, CLARIFY_VISUAL_STYLES, type ClarifyLang, type ClarifyPayload } from "../../src/shared/types";

type Json = Record<string, any>;
type Wording = ClarifyRow[ClarifyLang];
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
const card = { ...buildSandboxDeck()[0]!, itemNumber: 93, eventId: "e1591" };
const message = (p: Record<string, unknown>, audience?: "agent") => formatClarifyMessage(card, check(p), audience ? { audience } : {});
const machine = (body: string) => JSON.parse(body.trim().split("\n").at(-1)!.slice("swipedeck: ".length)) as Json;
const LANGS: ClarifyLang[] = ["ja", "en"];

describe("the table of reasons", () => {
  test("every reason is complete, in both languages, and no two say the same", () => {
    for (const lang of LANGS) {
      for (const pick of [(w: Wording) => w.title, (w: Wording) => w.hint, (w: Wording) => w.step, (w: Wording) => w.lines.join(" "), (w: Wording) => w.show.lines.join(" "), (w: Wording) => w.show.hint, (w: Wording) => w.show.action]) {
        const texts = CLARIFY_KNOWN_IDS.map((id) => pick(clarifyRow(id)[lang]));
        for (const text of texts) expect(text).toMatch(/\S/);
        expect(new Set(texts).size).toBe(CLARIFY_KNOWN_IDS.length);
      }
      for (const group of CLARIFY_GROUPS) for (const text of Object.values(group[lang])) expect(text).toMatch(/\S/);
    }
    expect(new Set(CLARIFY_KNOWN_IDS).size).toBe(CLARIFY_KNOWN_IDS.length);
    for (const row of CLARIFY_ROWS) expect(Object.keys(icons)).toContain(`clarify_${row.id}`);
  });

  test("a button's name takes two lines; in Japanese it is the title that messages use", () => {
    for (const row of CLARIFY_ROWS) {
      expect(row.ja.lines.join("")).toBe(row.ja.title.replace(" ", ""));
      for (const lang of LANGS) for (const line of [...row[lang].lines, ...row[lang].show.lines]) expect(line.trim().length).toBeGreaterThan(1);
    }
  });

  test("nine tiles in a fixed order; the two that open a panel come first", () => {
    expect(CLARIFY_REASON_IDS).toEqual(["term", "visual", "why", "access", "consequence", "verify", "discuss", "remix", "reframe"]);
    expect([clarifyRow("why").ja.title, clarifyRow("why").en.lines.join(" ")]).toEqual(["なんでそうなったん？", "Why did this happen?"]);
  });

  test("every picture is drawn on the same grid with the inherited line: no width, color or fill of its own", () => {
    for (const row of CLARIFY_ROWS) {
      const marks = icons[`clarify_${row.id}` as keyof typeof icons] as ReadonlyArray<readonly [string, Record<string, unknown>]>;
      expect(marks.length).toBeWithin(1, 8);
      for (const [, attrs] of marks) for (const own of ["stroke", "stroke-width", "fill", "transform", "style"]) expect(Object.keys(attrs), row.id).not.toContain(own);
    }
  });

  test("groups are used, in order, and never split up", () => {
    const seen = CLARIFY_ROWS.map((row) => row.group).filter((g, i, all) => g !== all[i - 1]);
    expect(seen).toEqual(CLARIFY_GROUPS.map((g) => g.id));
  });

  test("an original value that is still a reason stands for itself", () => {
    for (const id of CLARIFY_KNOWN_IDS) if ((CLARIFY_REASONS as readonly string[]).includes(id)) expect(clarifyRow(id).legacy as string).toBe(id);
    // Older screens may send any of the four, so each keeps a row, on the screen or not.
    for (const reason of CLARIFY_REASONS) expect(CLARIFY_KNOWN_IDS).toContain(reason);
  });

  test("the docs name every reason", () => {
    const rows = [...read("docs/ASKING.md").matchAll(/^\| `(\w+)` \| ([^|]+) \|/gm)].map((m) => [m[1], m[2]!.trim()]);
    const table = CLARIFY_ROWS.map((row) => [row.id, row.ja.title]);
    expect(rows.filter(([id]) => CLARIFY_REASON_IDS.some((r) => r === id))).toEqual(table);
    for (const doc of ["docs/INTEGRATIONS.md", "docs/REFERENCE.md", "README.md"]) for (const id of CLARIFY_REASON_IDS) expect(read(doc)).toContain(`\`${id}\``);
  });

  test("ways to show it: complete, each with a picture; the screen uses the same names, shorter in English", () => {
    for (const [lang, words] of [["ja", JA], ["en", EN]] as const) {
      expect(Object.keys(CLARIFY_VISUAL_TEXT[lang])).toEqual([...CLARIFY_VISUAL_STYLES]);
      const text = words as Record<string, string>;
      for (const style of CLARIFY_VISUAL_STYLES) {
        expect(CLARIFY_VISUAL_TEXT[lang][style].step).toMatch(/\S/);
        const name = text[`clarify.visual.${style}.name`]!;
        if (lang === "ja") expect(name).toBe(CLARIFY_VISUAL_TEXT.ja[style].name);
        else expect(name.length).toBeWithin(1, 9);
        expect(Object.keys(icons)).toContain(`show_${style}`);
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
    expect(check({ reasons: ["reframe", "visual", "reframe", "term"], note: "x" }).reasons).toEqual(["term", "visual", "reframe"]);
    expect(check({ reasons: [...CLARIFY_REASON_IDS].reverse() }).reasons).toEqual([...CLARIFY_REASON_IDS]);
    const bad = [[], [...CLARIFY_REASON_IDS, "term"], ["nope"], ["context"], ["dense", "context"], ["split"], ["visual", "nope"], [["visual"]], [null], "visual", { 0: "visual", length: 1 }, null, 3, true];
    for (const reasons of bad) expect(code({ reasons })).toBe("bad_reason");
    expect(() => check({ reasons: [] })).toThrow(`reasons must be 1 to ${CLARIFY_ROWS.length} of ${CLARIFY_REASON_IDS.join(", ")}`);
    expect(code({ reason: "verify" })).toBe("bad_reason");
    expect(code({ reason: "dense" })).toBe("bad_reason");
    expect(code({ reason: "nope", reasons: ["visual"] })).toBe("bad_reason");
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

  test("おまかせ asks again with images first, and once more when the slow things are ready; `verify` ends with a pick", () => {
    const steps = (lang: ClarifyLang) => clarifySteps({ reason: "visual", reasons: ["visual", "verify"], visualStyle: "auto", lang });
    const [ja, en] = [steps("ja"), steps("en")];
    expect(ja[0]).toMatch(/おまかせ: まず原寸の画像.*すぐ問いを出し直す。.*続けて作り、画像と一緒に付けて同じ問いを出し直す。/);
    expect(en[0]).toMatch(/Attach full-size images first .* ask again right away\. .* make it next and ask the same question again/);
    expect([ja[1]!.endsWith("推しを 1 つ示す。"), en[1]!.endsWith("Then recommend one option.")]).toEqual([true, true]);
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
      [["reframe", "visual"], false, "visual"],
      [["dense", "verify", "consequence"], false, "consequence"],
      [["term", "verify"], false, "consequence"],
      [["term", "remix"], false, "context"],
      [["verify", "reframe"], false, "consequence"],
      [["verify", "dense"], false, "context"],
      ...CLARIFY_KNOWN_IDS.map((id): [ClarifyReasonId[], boolean, string] => [[id], true, clarifyRow(id).legacy]),
    ];
    for (const [reasons, words, want] of cases) expect([reasons, legacyReason(reasons, words)]).toEqual([reasons, want as never]);
  });

  test("the client's `reason` is not trusted, and what replaces it passes a server that knows only `reason`", () => {
    expect(check({ reason: "term", reasons: ["verify"] }).reason).toBe("consequence");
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
    const m = message({ reasons: ["dense"] });
    expect(m.subject).toBe("SWIPEDUCK 分からん #93: 文字だらけで重い");
    expect(m.body).toContain("分からない理由: 文字だらけで重い\nお願い: まず古い Needs you を解除し、in-progress にしてください。次のとおり直して、選択肢付きのカードで問いを出し直してください。\n1. 要点 3 行と短い比較表に縮め、1 画面で違いが読める形にする。\n\n（SwipeDuck から · 分からん）");
    expect(machine(m.body)).toEqual({ v: 1, item: 93, ask: "e1591", kind: "clarify", reason: "context", reasons: ["dense"], unknownTerms: [], note: null });
  });

  test("an older screen's `context` alone: its title and its request, as before", () => {
    const m = message({ note: "急ぎ？" });
    expect(m.subject).toBe("SWIPEDUCK 分からん #93: 前提・背景が見えない");
    expect(m.body).toContain("分からない理由: 前提・背景が見えない\nお願い: まず古い Needs you を解除し、in-progress にしてください。なぜ今決めるのか、決まらないと何が止まるのかを書き直して、問いを出し直してください。\n\nひとこと: 急ぎ？");
    expect(m.body).not.toContain("1. ");
    expect(clarifyRequestText(check({ note: "急ぎ？" }))).toBe(clarifyRow("context").ja.step);
    expect(CLARIFY_REASON_IDS).not.toContain("context");
  });

  test("discuss alone and with other reasons: give advice on a new card without waiting for chat", () => {
    for (const lang of LANGS) {
      const advice = lang === "ja"
        ? ["返事を待たずに", "率直なおすすめ", "理由と良い点・悪い点", "やさしい言葉", "おすすめで進める／別の角度から考える／保留する"]
        : ["without waiting for a reply", "honest recommendation", "trade-offs", "plain language", "taking your recommendation", "exploring another angle", "on hold"];
      for (const reasons of [["discuss"], ["discuss", "verify", "remix"], ["dense", "discuss"]]) {
        const r = check({ reasons, lang });
        const { body } = message({ reasons, lang });
        for (const text of [body, message({ reasons, lang }, "agent").body, clarifyRequestText(r)]) {
          for (const part of advice) expect(text).toContain(part);
        }
        expect(body).toContain("チャットで考えを返す(NO_REPLY不可)");
        expect(machine(body).reasons).toEqual(r.reasons);
      }
    }
  });

  test("three reasons, a style, words and a note", () => {
    const m = message({ reasons: ["consequence", "term", "visual"], visualStyle: "compare", unknownTerms: ["npm", "OIDC"], note: "別案を3つ" });
    expect(m.subject).toBe("SWIPEDUCK 分からん #93: 言葉が難しい ほか2件");
    expect(m.body).toContain("分からない理由: 言葉が難しい、画面・図で見たい（比較画像）、選ぶと何が起きるか\n分からなかった言葉: npm、OIDC\n");
    expect(m.body).toContain("\n2. 実物を直接添付して出し直す（縮小の詰め込みはしない）。比較画像: 1 案 1 枚・原寸。\n3. 起きること、困る場面");
    expect(m.body).toContain("\nひとこと: 別案を3つ\n");
    expect(m.body).toContain("--comment 'SD分からん: 分からん（言葉が難しい ほか2件）'");
    expect(machine(m.body)).toMatchObject({ reason: "term", reasons: ["term", "visual", "consequence"], visualStyle: "compare", note: "別案を3つ" });
  });

  test("English, with the parts agents match on unchanged", () => {
    const m = message({ reasons: ["visual", "verify"], visualStyle: "compare", lang: "en", unknownTerms: ["npm"], note: "include competitors" });
    expect(m.subject).toBe("SWIPEDUCK 分からん #93: Show me +1");
    expect(m.body).toStartWith("The owner could not decide on #93 \"");
    expect(m.body).toContain("Reasons: Show me (Compare images), Are you sure? Check again\nWords not understood: npm\nFirst clear the old Needs you by moving this item to in-progress. Address every step below and send a new swipeable card with choices.\n1. Attach the real thing (never a shrunken collage). One full-size image per option.\n2. Separate what you have verified");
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
        const cardRequest = lang === "ja" ? "選択肢付きのカード" : "swipeable card with choices";
        expect(clarifyRequestText(check({ reasons, lang, note: "x" }))).toContain(cardRequest);
        for (const audience of [undefined, "agent"] as const) {
          const { subject, body } = message({ reasons, lang, note: "x" }, audience);
          expect(CLARIFY_REASON_IDS.filter((id) => body.includes(clarifyRow(id)[lang].step))).toEqual(reasons);
          expect(body.split("\n").filter((l) => /^\d+\. /.test(l))).toHaveLength(reasons.length);
          expect(body).toContain(cardRequest);
          if (audience === "agent") {
            expect(body).not.toContain("orca bot item");
          } else {
            expect(body.match(/--status [a-z-]+/g)).toEqual(["--status in-progress", "--status needs-you"]);
            expect(body).toMatch(/orca bot item show 93.*orca bot item set 93 --status needs-you --expected-version <NEW_V> .*--ask .*--option .*--option /);
          }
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

describe("`why`, the stronger `verify`, and the retired `dense`", () => {
  test("`why` asks for the background, the cause, the assumptions, what was dropped and the reasoning", () => {
    const step = (lang: ClarifyLang) => clarifySteps({ reason: "context", reasons: ["why"], lang })[0]!;
    for (const part of ["経緯", "原因", "判断の前提", "捨てた案", "思考プロセス", "説明し直す"]) expect(step("ja")).toContain(part);
    for (const part of ["background", "root cause", "assumptions", "options you dropped", "reasoning process"]) expect(step("en")).toContain(part);
  });

  test("`why` goes together with `visual`, and with every other reason", () => {
    const m = message({ reasons: ["why", "visual"], visualStyle: "illustration" });
    expect(m.subject).toBe("SWIPEDUCK 分からん #93: 画面・図で見たい ほか1件");
    expect(m.body).toContain("分からない理由: 画面・図で見たい（漫画・図解）、なんでそうなったん？\n");
    expect(m.body).toContain(`\n1. ${clarifyRow("visual").ja.step}${CLARIFY_VISUAL_TEXT.ja.illustration.step}\n2. ${clarifyRow("why").ja.step}\n`);
    expect(machine(m.body)).toMatchObject({ reason: "visual", reasons: ["visual", "why"], visualStyle: "illustration" });
    for (const other of CLARIFY_REASON_IDS) if (other !== "why") expect(check({ reasons: ["why", other] }).reasons).toHaveLength(2);
  });

  test("`verify` also asks to fill research gaps with current and competitor examples and primary sources, cited", () => {
    const step = (lang: ClarifyLang) => clarifySteps({ reason: "consequence", reasons: ["verify"], lang })[0]!;
    for (const part of ["最新・競合事例", "一次情報", "リサーチ不足を補い", "出典を付ける"]) expect(step("ja")).toContain(part);
    for (const part of ["research gaps", "current information", "competitor examples", "primary sources", "cite them"]) expect(step("en")).toContain(part);
  });

  test("`dense` is off the screen, but a page that is still open can send it, alone or with others, and is understood", () => {
    expect(CLARIFY_REASON_IDS).not.toContain("dense");
    expect(CLARIFY_ACCEPTED_IDS).toEqual(CLARIFY_KNOWN_IDS.filter((id) => id !== "context"));
    expect(check({ reasons: ["dense"] })).toMatchObject({ reason: "context", reasons: ["dense"] });
    expect(check({ reasons: ["reframe", "dense", "term"] }).reasons).toEqual(["term", "dense", "reframe"]);
    // All nine tiles of the older screen at once.
    expect(check({ reasons: CLARIFY_REASON_IDS.map((id) => (id === "why" ? "dense" : id)) }).reasons).toHaveLength(9);
    for (const [lang, title] of [["ja", "文字だらけで重い"], ["en", "Too much text"]] as const) {
      const { subject, body } = message({ reasons: ["dense"], lang });
      expect(subject).toEndWith(`: ${title}`);
      expect(body).toContain(`1. ${clarifyRow("dense")[lang].step}`);
      // The id itself stays in the machine line; what people read has the name.
      expect(body.split("\n").filter((l) => l.includes("dense") && !l.startsWith("swipedeck: "))).toEqual([]);
      const line = clarifySummary({ reason: "context", reasons: ["dense", "verify"], unknownTerms: [], lang });
      expect(line).toContain(title);
      expect(line).not.toContain("dense");
    }
  });
});

describe("summaries", () => {
  test("history line, short title", () => {
    expect(clarifySummary(check({ reasons: ["term", "visual"], visualStyle: "compare", unknownTerms: ["npm", "OIDC"] }))).toBe("分からん: 言葉が難しい、画面・図で見たい（比較画像）（npm、OIDC）");
    expect(clarifySummary(check({ reasons: ["term", "visual"], unknownTerms: ["npm"], lang: "en" }))).toBe("Clarify: Hard words, Show me (npm)");
    expect(clarifySummary({ reason: "context", unknownTerms: [] })).toBe("分からん: 前提・背景が見えない");
    for (const lang of LANGS) expect(reasonTitles({ reason: "term", reasons: CLARIFY_REASON_IDS, visualStyle: "illustration", lang }).length).toBeLessThan(HISTORY_SUMMARY_MAX);
    expect(shortTitle(["dense"])).toBe("文字だらけで重い");
    expect([shortTitle(["term", "remix", "dense"]), shortTitle(["term", "remix", "dense"], "en")]).toEqual(["言葉が難しい ほか2件", "Hard words +2"]);
  });

  test("over HTTP: inbox, small views, history and the log carry every reason", async () => {
    const logs: string[] = [];
    const token = "t".repeat(44);
    const app = createApp({ allowedHosts: ["clarify.test"], providers: "inbox", inboxToken: token, inboxStorePath: null, log: (m) => logs.push(m) });
    const origin = "http://clarify.test";
    const call = async (path: string, body?: unknown) => {
      const headers = { host: "clarify.test", origin, "content-type": "application/json", ...(path.startsWith("/api/inbox/") ? { authorization: `Bearer ${token}` } : { "x-swipedeck-token": app.token }) };
      const res = await app.fetch(new Request(origin + path, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) }));
      return { status: res.status, json: (await res.json()) as Json };
    };
    const send = (extra: Json) => {
      const { ask } = app.inbox!.create({ agent: "Example", title: "認証方式", question: "OIDC にしますか？", options: [{ label: "する" }, { label: "しない" }] });
      return call("/api/clarify", { cardId: ask.cardId, botName: ask.agent, itemNumber: ask.itemNumber, mode: "live", confirmLive: true, reason: "visual", ...extra }).then((r) => ({ ...r, id: ask.id }));
    };
    const picked = { reasons: ["verify", "visual"], visualStyle: "prototype", lang: "en" };
    const { status, id } = await send(picked);
    expect(status).toBe(200);
    const request = clarifyRequestText(check(picked));
    const full = (await call(`/api/inbox/asks/${id}`)).json.ask.resolution.clarify;
    expect(full).toEqual({ reason: "visual", reasons: ["visual", "verify"], visualStyle: "prototype", lang: "en", reasonText: "Show me (Prototype), Are you sure? Check again", request, unknownTerms: [], note: null });
    const small = { reason: "visual", reasons: ["visual", "verify"], visualStyle: "prototype", request, unknownTerms: [], note: null };
    expect((await call(`/api/inbox/asks/${id}?view=minimal`)).json.ask.clarify).toEqual(small);
    const standard = JSON.stringify((await call(`/api/inbox/asks/${id}?view=standard`)).json);
    expect(standard).toContain(JSON.stringify(request));
    expect((await call("/api/history")).json.items[0].summary).toBe("Clarify: Show me (Prototype), Are you sure? Check again");
    expect(logs.some((l) => l.startsWith("[clarify]") && l.includes(" visual+verify sent=true"))).toBe(true);

    const one = await send({ reasons: ["dense"] });
    expect((await call(`/api/inbox/asks/${one.id}`)).json.ask.resolution.clarify.request).toBe(clarifyRequestText(check({ reasons: ["dense"] })));
    // From a page opened before the update: accepted, and the history shows its name.
    expect(one.status).toBe(200);
    expect((await call("/api/history")).json.items.map((i: Json) => i.summary)).toContain("分からん: 文字だらけで重い");
    const talk = await send({ reasons: ["discuss"] });
    expect((await call(`/api/inbox/asks/${talk.id}?view=minimal`)).json.ask.clarify.request).toContain("返事を待たずに必ず選択肢付きのカードを出し直してください。");
    for (const [bad, want] of [[{ reasons: ["nope"] }, "bad_reason"], [{ visualStyle: "hologram" }, "bad_visual"]] as const) {
      const r = await send(bad);
      expect([r.status, r.json.code, app.inbox!.get(r.id)!.status]).toEqual([400, want, "pending"]);
    }
  });
});
