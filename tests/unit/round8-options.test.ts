import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GenericInbox } from "../../src/server/inbox";
import { buildMediaPolicy, MediaRegistry } from "../../src/server/security";
import type { Card } from "../../src/shared/types";
import { installMiniDom, type InstalledDom } from "./helpers/mini-dom";

describe("Round 8: unified option rendering & effect-line class across 1-media PDF and multi-media cards", () => {
  let dom: InstalledDom;
  let cardView: typeof import("../../src/client/card-view");
  let tmpDir: string;
  let pdfCard: Card;
  let seqCard: Card;

  beforeAll(async () => {
    dom = installMiniDom({ language: "ja-JP" });
    cardView = await import("../../src/client/card-view");
    tmpDir = mkdtempSync(join(tmpdir(), "sd-r8-unit-"));
    const pdfPath = join(tmpDir, "spec.pdf");
    writeFileSync(pdfPath, "%PDF-1.4\n%%EOF\n");
    const reg = new MediaRegistry(buildMediaPolicy({ roots: [tmpDir] }));
    const box = new GenericInbox({ storePath: null, register: (p, n) => reg.register(p, n) });
    const createdPdf = box.create({
      agent: "Codex",
      title: "設計仕様書 PDF（3ページ）の仕上がり確認",
      media: [{ path: pdfPath, name: "spec.pdf" }],
      questions: [
        {
          prompt: "設計仕様書 PDF（全3ページ）をこの版で確定してよいですか？",
          recommended: 0,
          options: [
            { label: "この PDF 版で確定する", detail: "全3ページのレイアウトと視認性に問題ありません" },
            { label: "2ページ目のコントラスト表だけ微調整する", detail: "余白と数値を再調整します" },
            { label: "コメントで修正指示を送る", detail: "修正ポイントをコメントで共有します" },
          ],
        },
      ],
    });
    pdfCard = box.card(createdPdf.ask.id)!;

    const createdSeq = box.create({
      agent: "Forge",
      title: "2段階確認",
      questions: [
        {
          prompt: "ステップ1を選んでください",
          recommended: 0,
          options: [
            { label: "案A", detail: "案Aの詳細説明" },
            { label: "案B", detail: "案Bの詳細説明" },
          ],
        },
        {
          prompt: "ステップ2を選んでください",
          recommended: 0,
          options: [{ label: "確定" }, { label: "保留" }],
        },
      ],
    });
    seqCard = box.card(createdSeq.ask.id)!;
  });

  afterAll(() => {
    dom.restore();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("1-media PDF 3-option card gets .direction-set and .choice-impact on all options (single & multi)", () => {
    expect(pdfCard.media.length).toBe(1);
    expect(pdfCard.media[0]!.kind).toBe("pdf");

    const root = document.createElement("article");
    root.id = "card";
    const ui = cardView.newCardUi();
    cardView.renderCardContent(root, pdfCard, ui, { index: 4, total: 4 });

    const ol = root.querySelector("ol.opts")!;
    expect(ol.classList.contains("direction-set")).toBe(true);
    const impacts = [...ol.querySelectorAll(".choice-impact")].map((el) => el.textContent);
    expect(impacts).toEqual([
      "全3ページのレイアウトと視認性に問題ありません",
      "余白と数値を再調整します",
      "修正ポイントをコメントで共有します",
    ]);

    // Selected option's .opt-details line must carry valid "opt-line" and "effect-line" classes (never "opt-lineeffect-line")
    const effectP = ol.querySelector(".opt.is-selected .opt-details p");
    expect(effectP).not.toBeNull();
    expect(effectP!.classList.contains("opt-line")).toBe(true);
    expect(effectP!.classList.contains("effect-line")).toBe(true);
    expect(effectP!.className).not.toContain("opt-lineeffect-line");

    // Multi-select mode on the same 1-media PDF card also uses .direction-set with direct .opt-check
    ui.multiOn = [true];
    const multiRoot = document.createElement("article");
    multiRoot.id = "card";
    cardView.renderCardContent(multiRoot, pdfCard, ui, { index: 4, total: 4 });
    const multiOl = multiRoot.querySelector("ol.opts")!;
    expect(multiOl.classList.contains("direction-set")).toBe(true);
    expect(multiOl.querySelectorAll(".choice-impact").length).toBe(3);
    const multiBtns = [...multiOl.querySelectorAll(".opt.multi")];
    expect(multiBtns.length).toBe(3);
    expect(multiBtns.every((b) => b.firstElementChild?.classList.contains("opt-check"))).toBe(true);
  });

  test("non-.direction-set sequence card also emits proper 'opt-line effect-line' classes", () => {
    const root = document.createElement("article");
    root.id = "card";
    cardView.renderCardContent(root, seqCard, cardView.newCardUi(), { index: 1, total: 1 });
    const ol = root.querySelector("ol.opts")!;
    expect(ol.classList.contains("direction-set")).toBe(false);
    const effectP = ol.querySelector(".opt.is-selected .opt-details p")!;
    expect(effectP.classList.contains("opt-line")).toBe(true);
    expect(effectP.classList.contains("effect-line")).toBe(true);
  });

  test("plainLines defensively separates opt-line from all structured modifier classes (effect-line, you/none, why)", () => {
    const reg = new MediaRegistry(buildMediaPolicy({ roots: [tmpDir] }));
    const box = new GenericInbox({ storePath: null, register: (p, n) => reg.register(p, n) });
    const created = box.create({
      agent: "Codex",
      title: "構造化オプションのクラス結合回帰",
      questions: [
        {
          prompt: "反映方式を選んでください",
          recommended: 0,
          options: [
            {
              label: "即時切替",
              effect: "本番トラフィックを新構成へ切り替えます",
              botDoes: "設定を反映して再起動します",
              youDo: "何もしない",
              reversible: "no",
              why: "旧キャッシュが即時破棄されます",
            },
            {
              label: "段階切替",
              effect: "一部のみ切り替えます",
              youDo: "動作確認をお願いします",
            },
          ],
        },
      ],
    });
    const card = box.card(created.ask.id)!;
    const root = document.createElement("article");
    root.id = "card";
    cardView.renderCardContent(root, card, cardView.newCardUi(), { index: 1, total: 1 });
    // The reason it cannot be undone sits in the option itself, after the other lines (#421 U2 r9).
    const lines = [...root.querySelectorAll(".opt.is-selected .opt-details p, .opt.is-selected > .opt-why")];
    expect(lines.length).toBe(4);
    expect(lines.map((p) => p.className)).toEqual([
      "opt-line effect-line",
      "opt-line",
      "opt-line none",
      "opt-line why opt-why",
    ]);
    for (const p of lines) {
      expect(p.classList.contains("opt-line")).toBe(true);
      expect(p.className).not.toMatch(/opt-line[a-z]/);
    }
  });
});
