// E2E: Vertical swipe (↑ / ↓) on long overflowing 3-option & 4-option cards at mobile 412px (high DPR & @2x).
// Reproduces the exact real-device report (1 attachment image + 3 explanation paragraphs + 3 detailed options),
// verifies smooth card-body touch scroll, boundary ↑/↓ swipes, continuous scroll-to-swipe handoff,
// accidental-commit protection, short 3/4-option cards, non-regression (←/→, image tap, multi-select, 原文,
// desktop mouse & keyboard, horizontal media strip), and captures Light/Dark @2x shots into .jade/fix-vertical-swipe-shots/.
// Synthetic data only.
import "../isolate-data-dir";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { encodePng } from "../../scripts/build";
import { BotAvatars } from "../../src/server/bot-avatars";
import { startServer } from "../../src/server/index";
import { buildMediaPolicy } from "../../src/server/security";

const ROOT = resolve(import.meta.dir, "../..");
const SHOTS = join(ROOT, ".jade", "fix-vertical-swipe-shots");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const chrome = [
  process.env.SWIPEDECK_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("chromium"),
  Bun.which("google-chrome"),
  Bun.which("chrome"),
].find((p): p is string => !!p && existsSync(p));
if (!chrome) throw new Error("Chrome/Chromium not found. After the script or 'bun run test:e2e --', pass --SWIPEDECK_CHROME=/path/to/chrome");

function makeTestImage(dir: string, name: string, width = 640, height = 360): string {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const band = Math.floor(y / 60) % 2 === 0;
      const accent = x > 48 && x < 240 && y > 48 && y < 140;
      rgba[i] = accent ? 62 : band ? 42 : 52;
      rgba[i + 1] = accent ? 118 : band ? 48 : 58;
      rgba[i + 2] = accent ? 176 : band ? 58 : 70;
      rgba[i + 3] = 255;
    }
  }
  const filePath = join(dir, name);
  writeFileSync(filePath, encodePng(width, height, rgba));
  return filePath;
}

const tempDir = mkdtempSync(join(tmpdir(), "swipedeck-vswipe-"));
const imgA = makeTestImage(tempDir, "preview-a.png", 640, 360);
const imgB = makeTestImage(tempDir, "preview-b.png", 640, 360);
const imgC = makeTestImage(tempDir, "preview-c.png", 640, 360);
const imgD = makeTestImage(tempDir, "preview-d.png", 640, 360);
const imgE = makeTestImage(tempDir, "preview-e.png", 640, 360);
const imgF = makeTestImage(tempDir, "preview-f.png", 640, 360);

const inboxToken = (randomUUID() + randomUUID()).replace(/-/g, "");
const { app, server } = startServer({
  host: "127.0.0.1",
  port: 0,
  providers: "inbox",
  liveEnabled: true,
  demoMode: false,
  historyStorePath: null,
  inboxStorePath: null,
  inboxToken,
  lexiconPath: null,
  demoShareEnabled: false,
  publicUrl: null,
  allowedHosts: ["127.0.0.1"],
  mediaPolicy: buildMediaPolicy({ roots: [tempDir] }),
  botAvatars: new BotAvatars({ botsDir: "", assetsDir: "" }),
  runner: async () => {
    throw new Error("mock: no Orca");
  },
  log: () => {},
} as any);

const origin = server.url.origin;
const inbox = app.inbox!;

// 1. Long 3-option card (1 attached image + 3 long paragraphs + 3 detailed options)
const long3 = { id: inbox.create({
  title: "UI レイアウト改善の方向性を確認したい",
  agent: "DesignBot",
  session: "モバイル実機検証",
  question: "添付スクリーンショットの余白と情報密度について、どの方向で進めますか？",
  body: [
    "添付のモック画面では、上部の見出しと本文カードの間にゆとりを持たせつつ、下部の主要アクションボタンが親指の自然な可動域に収まるよう再構成しました。文字サイズを標準より一段引き上げた場合でも、重要ラベルが途中で折り返されて読みにくくなる箇所を抑えています。",
    "一方で、縦幅が限られる端末ではカード本文と選択肢リストを同時に収めきれないケースがあり、説明文を読み切るためのスクロール操作と、上方向スワイプによる第3選択肢の決定操作が競合しない設計が不可欠です。比較表の余白と行間もあわせて調整しています。",
    "以下の3案はいずれも既存テーマのコントラスト基準と横幅0pxはみ出し制約を満たしています。運用上のメンテナンス負荷と初回視認性のバランスを見て、採用する方針を1つ選んでください。",
  ].join("\n\n"),
  media: [{ path: imgA }],
  // Since the option comparison table moved to the 原文 sheet, before / after is what keeps this card taller than the viewport.
  before: "見出しと本文カードの間の余白が狭く、主要アクションボタンが画面上部に寄っているため、片手持ちでは親指が届きにくく、長い説明文を読み切る前に選択肢へ触れてしまうことがある。文字サイズを一段引き上げると重要ラベルが途中で折り返され、比較表の行間も詰まって読みにくい。さらに、縦幅が限られる端末ではカード本文と選択肢リストを同時に収めきれず、説明文を読むためのスクロール操作と上方向スワイプによる決定操作が同じ指の動きで競合し、意図しない確定が起きる場面が実機検証で何度か確認されている",
  after: "見出しと本文の間にゆとりを持たせ、主要アクションボタンを親指の可動域に収めたうえで、長い説明文はスクロールで読み切ってから上方向スワイプで第3選択肢を決定できる。文字サイズを一段引き上げても重要ラベルは折り返されず、比較表の余白と行間も読みやすい間隔に揃う。さらに、縦幅が限られる端末でもスクロール操作と決定スワイプの判定が分離され、読み終えて端まで到達したあとに改めて上方向へ引き切った場合だけ第3選択肢が確定するため、意図しない確定が起きない",
  options: [
    {
      label: "A案: 標準密度＋段階スクロールで進める",
      recommended: true,
      detail: "変わること: 余白と文字サイズを保ったまま長い本文はスクロール後に↑スワイプで決定可能 / よい点: 可読性が最も高い / 手間: なし",
    },
    {
      label: "B案: 見出しと本文を圧縮して1画面優先にする",
      detail: "変わること: 本文を2行に要約し添付画像を小さく固定表示する / よい点: ほとんどの端末でスクロール不要 / 悪い点: 背景説明が原文シート送りになる",
    },
    {
      label: "C案: 比較重視のカード構成に切り替える",
      detail: "変わること: 選択肢ごとの差分を先頭に集約し、添付プレビューは折りたたみ帯にする / よい点: 判断材料を一覧しやすい / 手間: 確認が1回増える",
    },
  ],
} as any).ask.cardId };

// 2. Long 4-option card (1 attached image + 3 long paragraphs + 4 detailed options -> →, ←, ↑, ↓)
const long4 = { id: inbox.create({
  title: "リリース告知ページの公開方式を選択",
  agent: "ReleaseBot",
  session: "公開準備",
  question: "添付の告知ページ案について、公開タイミングと配信チャネルをどれにしますか？",
  body: [
    "告知ページの初回ドラフトと添付のヒーロー画像を生成しました。モバイル幅412pxでの折り返しとダーク・ライト双方の視認性を確認済みで、本文は3段落構成で導入背景・主な変更点・今後の予定を順番に説明しています。",
    "今回は既存ユーザー向けの案内だけでなく、新規訪問者が最初の1画面で概要を掴めるように構成しています。公開後のフィードバック収集を優先するか、事前レビューを1日挟むかによって準備フローが変わります。",
    "4つの選択肢それぞれで公開日時と事前チェック範囲が異なります。現状のスケジュールと優先度に合わせて、右・左・上・下のいずれかで決定してください。",
  ].join("\n\n"),
  media: [{ path: imgA }],
  // Since the option comparison table moved to the 原文 sheet, before / after is what keeps this card taller than the viewport.
  before: "告知ページは社内レビュー用の下書きのままで、ヒーロー画像と本文3段落の構成は確定しているが、公開日時と配信チャネルが決まっていないため告知の準備フローを始められない。問い合わせ対応の体制や既知の制限事項の掲載方針も未確定のまま残っている。さらに、既存ユーザー向けの案内と新規訪問者向けの概要説明のどちらを優先するかも決まっておらず、公開後のフィードバック収集と事前レビューのどちらに時間を割くかで準備担当の作業順序が変わってしまう。そのうえ、配信チャネルごとに必要な素材の形式と文字数の上限が異なるため、公式サイトのお知らせ欄・メールマガジン・アプリ内通知それぞれの原稿を個別に用意する必要があり、公開時刻が決まらないままでは翻訳担当と校正担当の作業枠も押さえられず、関係者への事前連絡も送れない状態が続いている",
  after: "選んだ方式に合わせて公開日時と事前チェック範囲が確定し、公式サイト・メールマガジン・アプリ内通知の送信順序と対象範囲もそのまま準備フローに反映される。問い合わせ対応の一次回答テンプレートと既知の制限事項の掲載方針も同時に確定する。さらに、既存ユーザー向けの案内と新規訪問者向けの概要説明の優先順位も決まり、公開後のフィードバック収集と事前レビューのどちらに時間を割くかが明確になるので、準備担当の作業順序が迷わず確定する。そのうえ、配信チャネルごとに必要な素材の形式と文字数の上限に合わせて、公式サイトのお知らせ欄・メールマガジン・アプリ内通知それぞれの原稿作成の締め切りが逆算され、翻訳担当と校正担当の作業枠もその場で押さえられるため、関係者への事前連絡も同じ日のうちに送ることができる",
  options: [
    {
      label: "今夜そのまま公開する",
      recommended: true,
      detail: "変わること: 本日21時に本番サイトとリリースノートを同時公開する / よい点: 最速で反応を得られる / 手間: なし",
    },
    {
      label: "明日朝にチーム確認後に公開",
      detail: "変わること: 翌朝10時に15分レビューを挟んでから公開する / よい点: 表現の最終チェックができる / 手間: 朝の確認のみ",
    },
    {
      label: "限定リンクで先行共有する",
      detail: "変わること: テスト用URLのみ先行配布し、一般公開は週末に行う / よい点: 実機での細部確認が確実 / 悪い点: 公開が2日遅れる",
    },
    {
      label: "今回は見送り次回まとめ公開",
      detail: "変わること: 告知を見送り次期アップデートと統合して発表する / よい点: 告知のインパクトを集中できる / 悪い点: 今回の修正が埋もれやすい",
    },
  ],
} as any).ask.cardId };

// 3. Short 3-option card (data-overflow="false")
const short3 = { id: inbox.create({
  title: "短い3択カードの確認",
  agent: "DesignBot",
  question: "通知音のプリセットはどれにしますか？",
  body: "短い説明のみ。",
  options: [
    { label: "柔らかなチャイム", recommended: true },
    { label: "クリック音のみ" },
    { label: "無音にする" },
  ],
} as any).ask.cardId };

// 4. Short 4-option card (data-overflow="false")
const short4 = { id: inbox.create({
  title: "短い4択カードの確認",
  agent: "ReleaseBot",
  question: "デフォルトの表示密度を選んでください。",
  body: "あとから設定で変更できます。",
  options: [
    { label: "標準", recommended: true },
    { label: "ゆったり" },
    { label: "コンパクト" },
    { label: "自動調整" },
  ],
} as any).ask.cardId };

// 5. Long card with 2-image horizontal media strip (non-regression check for nested pan-x inside touch-action: none)
const longStrip = { id: inbox.create({
  title: "複数添付ストリップ＋長文カード",
  agent: "DesignBot",
  question: "4枚の添付画像を見比べた上で方針を選んでください。",
  body: [
    "複数枚の画像を横スクロール帯で並べた長文カードでも、帯の上を横に払えば画像ストリップがスクロールし、カード本文の縦スクロールおよび上下スワイプが干渉しないことを確認します。",
    "第2段落ではモバイル端末の狭い縦領域でカード全体がオーバーフロー状態に入ったときも、ストリップ内の横スクロール操作と画像タップ拡大が維持されることを検証します。",
    "第3段落では各候補の差分・工数・運用リスクを比較できるよう十分な説明文を用意し、412×915 画面でも確実に縦スクロールが発生する状態を作ります。",
    "第4段落として、本文の閲覧後にカード最下部から上スワイプで決定できること、およびストリップ上の横スワイプがカード本体を誤決定しないことを合わせて確認します。",
  ].join("\n\n"),
  media: [{ path: imgA }, { path: imgB }, { path: imgC }, { path: imgD }, { path: imgE }, { path: imgF }],
  // Since the option comparison table moved to the 原文 sheet, before / after is what keeps this card taller than the viewport.
  before: "現在のトップ画面は暫定の配色とレイアウトのままで、見出しと本文の階層が弱く、屋外では文字が背景に埋もれて読みにくい。さらに、複数の候補画像を見比べる手段がなく、どの案を採用すべきか判断するには個別に画像を開いて往復する必要があり、比較に時間がかかっている。加えて、狭い縦領域の端末では画像と本文と選択肢を同時に収めきれず、どこまで読んだかを見失いやすいうえ、画像を拡大表示してから戻るたびに読んでいた位置がずれてしまい、比較の途中で判断材料を取りこぼすことがある",
  after: "選んだ候補の配色とレイアウトが全画面へ適用され、見出しと本文の階層がはっきりして屋外でも読みやすくなる。さらに、候補画像は横スクロール帯で並べて比較でき、帯の上を横に払っても本文の縦スクロールや上下スワイプと干渉しないので、判断までの往復がなくなる。加えて、狭い縦領域の端末でも本文は縦スクロールで最後まで読み切れ、画像をタップして拡大表示してから戻っても読んでいた位置が保たれるため、比較の途中で判断材料を取りこぼすことがなく、最下部から上スワイプで決定できる",
  options: [
    { label: "1枚目を採用して全体へ展開する", recommended: true, detail: "変わること: 1枚目の配色とレイアウトを全画面へ適用する / よい点: 落ち着いた印象で視認性が高い / 手間: なし" },
    { label: "2枚目を採用してコントラストを強める", detail: "変わること: 2枚目の強調配色を全画面へ適用する / よい点: 屋外でも見やすい / 悪い点: 情報密度が少し上がる" },
    { label: "3枚目と4枚目を組み合わせる", detail: "変わること: 見出しは3枚目、本文は4枚目の構成に統合する / よい点: 両方の長所を取れる / 手間: 調整が1回必要" },
    { label: "今回は見送り追加モックを作る", detail: "変わること: 今回の差し替えを保留し別案を追加生成する / よい点: 納得いくまで比べられる / 悪い点: 公開が遅れる" },
  ],
} as any).ask.cardId };

// 6. Long rich card for P2-1: inline-link, overflowing card-links strip, short code-pre (open), and tall/wide code-pre
const longRich = { id: inbox.create({
  title: "リンクとコードブロックを含む長文カード検証",
  agent: "DesignBot",
  session: "P2-1 スクロール委譲",
  question: "仕様書 https://example.com/swipedeck-spec-v2 と以下のコード差分を確認して方針を選んでください。",
  body: [
    "リンク https://example.com/swipedeck-guide を本文内に含めつつ、複数の参照リンク帯・短いコードブロック・縦横に溢れる長いコードブロックを同一カード内に配置しています。",
    "第2段落ではモバイル幅412pxでカード本文が確実に縦オーバーフロー状態になり、リンクや折りたたみ見出し・短いコード欄の上から縦ドラッグしても自然にカード本文がスクロールすることを検証します。",
    "第3段落では通常タップでのリンク反応・details開閉・リンク帯の横スクロール・長いコード欄の内部縦横スクロールが一切損なわれないことを確認します。",
  ].join("\n\n"),
  links: [
    { url: "https://example.com/doc-1", label: "設計メモ 01 (モバイル挙動)" },
    { url: "https://example.com/doc-2", label: "ベンチマーク結果 02" },
    { url: "https://example.com/doc-3", label: "アクセシビリティ確認 03" },
    { url: "https://example.com/doc-4", label: "リリースノート草案 04" },
  ],
  code: [
    {
      label: "short-snippet.ts",
      lang: "ts",
      content: "const edgeEps = 2;\nexport const canScroll = (rem: number) => rem > edgeEps;\nexport const axisRatio = 1.15;",
    },
    {
      label: "tall-wide-snippet.ts",
      lang: "ts",
      content: Array.from(
        { length: 22 },
        (_, i) => `export const line_${String(i + 1).padStart(2, "0")} = "very-long-horizontal-token-for-nested-code-pre-horizontal-and-vertical-scroll-verification-${i + 1}";`,
      ).join("\n"),
    },
  ],
  // Since the option comparison table moved to the 原文 sheet, before / after is what keeps this card taller than the viewport.
  before: "現在はリンクや折りたたみ見出し、短いコード欄の上から縦にドラッグすると、その要素が指の動きを先に受け取ってしまい、カード本文がスクロールしないことがある。そのうえ、長いコード欄の内側で縦横にスクロールした勢いがカード全体へ伝わり、意図せず選択肢が決まりかける場面もあり、仕様書とコード差分を落ち着いて読み比べることが難しい状態になっている",
  after: "リンクや折りたたみ見出し、短いコード欄の上から縦にドラッグしても、カード本文が自然にスクロールし、通常のタップではリンクが開き折りたたみも開閉する。そのうえ、長いコード欄の内側では縦横のスクロールがその中だけで完結し、勢いがカード全体へ伝わらないため、仕様書とコード差分を落ち着いて読み比べたうえで、最下部から確実に方針を選べるようになる",
  options: [
    { label: "現行仕様のまま進める", recommended: true, detail: "変わること: 縦ドラッグを親スクロールへ委譲しタップは維持する / よい点: 読みやすい / 手間: なし" },
    { label: "リンク帯を最下部へ移す", detail: "変わること: 参照リンク帯を選択肢の下へ移動する / よい点: 本文が先頭に来る / 悪い点: 参照しにくい" },
    { label: "コード欄を既定で閉じる", detail: "変わること: すべてのコードブロックを折りたたみ初期状態にする / よい点: 省スペース / 手間: 毎回開く必要" },
    { label: "今回は保留して再計測する", detail: "変わること: 追加の実機トレースを取ってから判断する / よい点: 確実 / 悪い点: 1日遅れる" },
  ],
} as any).ask.cardId };

async function touchDrag(
  cdp: CDPSession,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opts: { steps?: number; stepMs?: number; hold?: boolean } = {},
): Promise<() => Promise<void>> {
  const steps = opts.steps ?? 12;
  const stepMs = opts.stepMs ?? 14;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
  });
  for (let i = 1; i <= steps; i++) {
    await sleep(stepMs);
    const x = x0 + ((x1 - x0) * i) / steps;
    const y = y0 + ((y1 - y0) * i) / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 1 }],
    });
  }
  const release = async () => {
    await sleep(stepMs);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  if (!opts.hold) await release();
  return release;
}

async function touchTap(cdp: CDPSession, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(x), y: Math.round(y), id: 1 }],
  });
  await sleep(30);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function touchPath(
  cdp: CDPSession,
  segments: Array<{ x: number; y: number; steps?: number; stepMs?: number }>,
): Promise<void> {
  const first = segments[0]!;
  let cx = first.x;
  let cy = first.y;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(cx), y: Math.round(cy), id: 1 }],
  });
  for (const seg of segments.slice(1)) {
    const steps = seg.steps ?? 6;
    const stepMs = seg.stepMs ?? 14;
    const x0 = cx;
    const y0 = cy;
    for (let i = 1; i <= steps; i++) {
      await sleep(stepMs);
      cx = x0 + ((seg.x - x0) * i) / steps;
      cy = y0 + ((seg.y - y0) * i) / steps;
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: Math.round(cx), y: Math.round(cy), id: 1 }],
      });
    }
  }
  await sleep(16);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function currentCardId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const c = document.getElementById("card") as HTMLElement | null;
    return !c || c.hidden ? null : c.dataset.cardId ?? null;
  });
}

async function gotoCard(page: Page, targetId: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    if ((await currentCardId(page)) === targetId) {
      await sleep(120);
      return;
    }
    await page.locator("#card [data-act=next-card]").click();
    await sleep(120);
  }
  throw new Error(`Could not navigate to card ${targetId}; currently on ${await currentCardId(page)}`);
}

async function undoAndWait(page: Page, expectedCardId: string): Promise<void> {
  await page.waitForSelector("[data-testid=undo-btn]:visible", { timeout: 5000 });
  await page.locator("[data-testid=undo-btn]").click();
  await page.waitForFunction(
    (id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId === id,
    expectedCardId,
    { timeout: 5000 },
  );
  await sleep(140);
}

async function getScrollMetrics(page: Page) {
  return page.evaluate(() => {
    const card = document.getElementById("card") as HTMLElement;
    const sc = card.querySelector<HTMLElement>(".card-scroll")!;
    const r = sc.getBoundingClientRect();
    const cs = getComputedStyle(sc);
    return {
      cardId: card.dataset.cardId,
      overflow: card.dataset.overflow,
      scrollTop: sc.scrollTop,
      scrollHeight: sc.scrollHeight,
      clientHeight: sc.clientHeight,
      maxScroll: Math.max(0, sc.scrollHeight - sc.clientHeight),
      touchAction: cs.touchAction,
      overscrollY: cs.overscrollBehaviorY,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
      tapHighlight: getComputedStyle(document.body).getPropertyValue("-webkit-tap-highlight-color"),
    };
  });
}

async function waitForScrollSettle(page: Page, timeoutMs = 1500): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let prev = (await getScrollMetrics(page)).scrollTop;
  let stable = 0;
  while (Date.now() < deadline) {
    await sleep(50);
    const cur = (await getScrollMetrics(page)).scrollTop;
    if (Math.abs(cur - prev) < 0.2) {
      stable += 1;
      if (stable >= 2) return cur;
    } else {
      stable = 0;
      prev = cur;
    }
  }
  return prev;
}

async function setMode(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate((m) => {
    (window as unknown as { swipedeckPrefs?: { set: (v: { scheme: string; mode: string }) => void } }).swipedeckPrefs?.set({
      scheme: "smoke",
      mode: m,
    });
  }, mode);
  await sleep(150);
}

async function captureShots(browser: Browser): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready='1'] #card:visible");
  await page.evaluate(() => document.fonts.ready);
  await sleep(220);

  const shot = async (filename: string, animations: "disabled" | "allow" = "disabled") => {
    await page.evaluate(() => {
      const msg = document.getElementById("arenaMsg") as HTMLElement | null;
      if (msg) msg.hidden = true;
    });
    const out = join(SHOTS, filename);
    await page.screenshot({ path: out, animations });
    const buf = new DataView(await Bun.file(out).arrayBuffer());
    assert.equal(buf.getUint32(16, false), 412 * 2, `${filename} width must be @2x (824px)`);
  };

  for (const mode of ["dark", "light"] as const) {
    await setMode(page, mode);

    // Long 3-option card: idle & mid-vertical-swipe ↑ (at bottom, spotlight locked)
    await gotoCard(page, long3.id);
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll");
      if (sc) sc.scrollTop = 0;
    });
    await sleep(120);
    const m3 = await getScrollMetrics(page);
    assert.equal(m3.overflow, "true", `shot ${mode}: long3 must be data-overflow=true`);
    assert.equal(m3.docOverflowX, 0, `shot ${mode}: long3 zero horizontal overflow`);
    await shot(`long-3opt-idle-${mode}.png`);

    // Scroll to bottom and hold an active ↑ swipe to show spotlight + card lift
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
      sc.scrollTop = sc.scrollHeight;
    });
    await sleep(80);
    const r3 = (await getScrollMetrics(page)).rect;
    const release3 = await touchDrag(cdp, r3.x + r3.width / 2, r3.y + r3.height * 0.65, r3.x + r3.width / 2, r3.y + r3.height * 0.65 - 110, {
      steps: 10,
      stepMs: 14,
      hold: true,
    });
    await sleep(80);
    const sp3 = await page.evaluate(() => {
      const sp = document.getElementById("spotlight") as HTMLElement;
      return { hidden: sp.hidden, dir: sp.dataset.dir, locked: sp.classList.contains("locked") };
    });
    assert.equal(sp3.hidden, false, `shot ${mode}: long3 spotlight visible during ↑ swipe`);
    assert.equal(sp3.dir, "up", `shot ${mode}: long3 spotlight dir=up`);
    assert.equal(sp3.locked, true, `shot ${mode}: long3 spotlight locked`);
    await shot(`long-3opt-swipe-up-${mode}.png`, "allow");
    // Pull back to origin before release so we don't dismiss the card during shot capture
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(r3.x + r3.width / 2), y: Math.round(r3.y + r3.height * 0.65), id: 1 }],
    });
    await release3();
    await sleep(160);

    // Long 4-option card: idle & mid-vertical-swipe ↓ (from top, spotlight locked)
    await gotoCard(page, long4.id);
    await page.evaluate(() => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll");
      if (sc) sc.scrollTop = 0;
    });
    await sleep(120);
    const m4 = await getScrollMetrics(page);
    assert.equal(m4.overflow, "true", `shot ${mode}: long4 must be data-overflow=true`);
    assert.equal(m4.docOverflowX, 0, `shot ${mode}: long4 zero horizontal overflow`);
    await shot(`long-4opt-idle-${mode}.png`);

    const r4 = m4.rect;
    const release4 = await touchDrag(cdp, r4.x + r4.width / 2, r4.y + r4.height * 0.35, r4.x + r4.width / 2, r4.y + r4.height * 0.35 + 110, {
      steps: 10,
      stepMs: 14,
      hold: true,
    });
    await sleep(80);
    const sp4 = await page.evaluate(() => {
      const sp = document.getElementById("spotlight") as HTMLElement;
      return { hidden: sp.hidden, dir: sp.dataset.dir, locked: sp.classList.contains("locked") };
    });
    assert.equal(sp4.hidden, false, `shot ${mode}: long4 spotlight visible during ↓ swipe`);
    assert.equal(sp4.dir, "down", `shot ${mode}: long4 spotlight dir=down`);
    assert.equal(sp4.locked, true, `shot ${mode}: long4 spotlight locked`);
    await shot(`long-4opt-swipe-down-${mode}.png`, "allow");
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: Math.round(r4.x + r4.width / 2), y: Math.round(r4.y + r4.height * 0.35), id: 1 }],
    });
    await release4();
    await sleep(160);
  }

  await cdp.detach();
  await ctx.close();
}

let browser: Browser | undefined;
try {
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  const pageErrors: string[] = [];

  // 1. Mobile high-DPR context (412x915 @ 2.625 DPR)
  const ctx = await browser.newContext({
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 2.625,
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(`mobile: ${e.message}`));
  const cdp = await ctx.newCDPSession(page);

  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("body[data-ready='1'] #card:visible");
  await page.evaluate(() => document.fonts.ready);
  await sleep(250);

  // --- A. Long 3-option card (1 image + 3 paragraphs + 3 detailed options) ---
  await gotoCard(page, long3.id);
  const m3 = await getScrollMetrics(page);
  assert.equal(m3.overflow, "true", `long 3-opt card must enter data-overflow=true (${JSON.stringify(m3)})`);
  assert.equal(m3.touchAction, "none", `overflow .card-scroll must have touch-action: none, got ${m3.touchAction}`);
  assert.equal(m3.overscrollY, "contain", `overflow .card-scroll must have overscroll-behavior-y: contain, got ${m3.overscrollY}`);
  assert.equal(m3.docOverflowX, 0, "zero horizontal overflow on long 3-opt card");
  assert.equal(m3.tapHighlight, "rgba(0, 0, 0, 0)", "transparent tap highlight preserved");

  const cx = m3.rect.x + m3.rect.width / 2;
  const midY = m3.rect.y + m3.rect.height * 0.55;

  // A1. Body vertical scroll works smoothly via touch drag (and does NOT commit)
  await touchDrag(cdp, cx, midY + 60, cx, midY - 60, { steps: 10, stepMs: 22 });
  await sleep(160);
  const afterScrollDown = await getScrollMetrics(page);
  assert.equal(afterScrollDown.cardId, long3.id, "reading scroll down does not dismiss card");
  assert(afterScrollDown.scrollTop > 40, `touch drag down scrolls .card-scroll (scrollTop=${afterScrollDown.scrollTop})`);

  // A2. Scroll back up to top via touch drag
  await touchDrag(cdp, cx, midY - 60, cx, midY + 180, { steps: 10, stepMs: 22 });
  await sleep(200);
  const afterScrollUp = await getScrollMetrics(page);
  assert.equal(afterScrollUp.cardId, long3.id, "scroll back up keeps 3-opt card (down is wall)");
  assert(afterScrollUp.scrollTop < afterScrollDown.scrollTop, `touch drag up decreases scrollTop (${afterScrollUp.scrollTop} < ${afterScrollDown.scrollTop})`);

  // A3. Scroll to bottom, then swipe ↑ from inside .card-scroll -> MUST commit ↑ (option 3)!
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(80);
  await touchDrag(cdp, cx, midY + 70, cx, midY - 70, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  const undoLabel3 = await page.textContent("#undoLabel");
  assert(undoLabel3?.includes("C案"), `long 3-opt ↑ swipe committed option 3 (got: ${undoLabel3})`);
  await undoAndWait(page, long3.id);

  // A4. Continuous upward drag from scrollTop=0 past bottom (> maxScroll + 95px) commits ↑ in one gesture!
  const m3Fresh = await getScrollMetrics(page);
  const remaining = m3Fresh.maxScroll - m3Fresh.scrollTop;
  // Position near bottom (35px remaining) so a single natural thumb swipe crosses bottom + 115px
  await page.evaluate((target) => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = Math.max(0, target);
  }, m3Fresh.maxScroll - 35);
  await sleep(60);
  await touchDrag(cdp, cx, m3Fresh.rect.y + m3Fresh.rect.height - 30, cx, m3Fresh.rect.y + m3Fresh.rect.height - 30 - 165, {
    steps: 14,
    stepMs: 14,
  });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  const undoLabel3Handoff = await page.textContent("#undoLabel");
  assert(undoLabel3Handoff?.includes("C案"), `continuous scroll-to-swipe handoff committed ↑ (remaining=${remaining}, got: ${undoLabel3Handoff})`);
  await undoAndWait(page, long3.id);

  // A5. Left & right swipes work cleanly from inside overflowing .card-scroll
  await touchDrag(cdp, cx - 40, midY, cx + 110, midY, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("A案"), "long 3-opt → swipe committed option 1");
  await undoAndWait(page, long3.id);

  await touchDrag(cdp, cx + 40, midY, cx - 110, midY, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("B案"), "long 3-opt ← swipe committed option 2");
  await undoAndWait(page, long3.id);

  // A6. Non-regression: tapping attachment image opens fullscreen viewer
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(60);
  const imgBox = await page.locator("#card [data-testid=card-media]").boundingBox();
  assert(imgBox && imgBox.height > 40, "attachment image visible on long 3-opt card");
  await touchTap(cdp, imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2);
  await page.waitForSelector("#fs:not([hidden])", { timeout: 4000 });
  await page.locator("[data-testid=fs-close-btn]").click();
  await page.waitForSelector("#fs[hidden]", { state: "attached", timeout: 4000 });

  // A7. Non-regression: 原文 sheet opens & closes cleanly
  await page.locator("#card [data-testid=card-original-btn]").click();
  await page.waitForSelector("#origBackdrop:not([hidden])", { timeout: 4000 });
  await page.locator("[data-testid=orig-close-btn]").click();
  await page.waitForSelector("#origBackdrop[hidden]", { state: "attached", timeout: 4000 });

  // A8. Non-regression: multi-select toggle, check, vertical scroll without commit, and → commit
  await page.locator("#card [data-testid=opts-multi-toggle]").click();
  await page.waitForSelector("#card .opts[data-select=multi]", { timeout: 3000 });
  await page.locator("#card .opt.multi").nth(0).click();
  await page.locator("#card .opt.multi").nth(2).click();
  await touchDrag(cdp, cx, midY + 40, cx, midY - 90, { steps: 10, stepMs: 18 });
  await sleep(160);
  assert.equal(await currentCardId(page), long3.id, "vertical drag in multi-select mode does not commit");
  await touchDrag(cdp, cx - 40, midY, cx + 110, midY, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long3.id, { timeout: 4000 });
  await undoAndWait(page, long3.id);
  await page.locator("#card [data-testid=opts-multi-toggle]").click();
  await page.waitForSelector("#card .opts:not([data-select=multi])", { timeout: 3000 });

  // --- B. Long 4-option card: ↑, ↓, →, ← ALL commit cleanly! ---
  await gotoCard(page, long4.id);
  const m4 = await getScrollMetrics(page);
  assert.equal(m4.overflow, "true", `long 4-opt card must enter data-overflow=true (${JSON.stringify(m4)})`);
  const cx4 = m4.rect.x + m4.rect.width / 2;
  const midY4 = m4.rect.y + m4.rect.height * 0.5;

  // B1. ↓ swipe immediately from scrollTop = 0
  await touchDrag(cdp, cx4, midY4 - 40, cx4, midY4 + 100, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("見送り"), "long 4-opt ↓ swipe committed option 4");
  await undoAndWait(page, long4.id);

  // B2. Scroll to bottom, then ↑ swipe
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(60);
  await touchDrag(cdp, cx4, midY4 + 60, cx4, midY4 - 80, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("先行共有"), "long 4-opt ↑ swipe committed option 3");
  await undoAndWait(page, long4.id);

  // B3. → swipe
  await touchDrag(cdp, cx4 - 40, midY4, cx4 + 110, midY4, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("今夜"), "long 4-opt → swipe committed option 1");
  await undoAndWait(page, long4.id);

  // B4. ← swipe
  await touchDrag(cdp, cx4 + 40, midY4, cx4 - 110, midY4, { steps: 10, stepMs: 14 });
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await page.textContent("#undoLabel"))?.includes("明日朝"), "long 4-opt ← swipe committed option 2");
  await undoAndWait(page, long4.id);

  // --- C. Short 3-option & 4-option cards (data-overflow="false") ---
  await gotoCard(page, short3.id);
  const ms3 = await getScrollMetrics(page);
  assert.equal(ms3.overflow, "false", "short 3-opt card stays data-overflow=false");
  for (const [dir, dx, dy, expectText] of [
    ["up", 0, -130, "無音"],
    ["right", 130, 0, "チャイム"],
    ["left", -130, 0, "クリック"],
  ] as const) {
    await touchDrag(cdp, ms3.rect.x + ms3.rect.width / 2, ms3.rect.y + ms3.rect.height / 2, ms3.rect.x + ms3.rect.width / 2 + dx, ms3.rect.y + ms3.rect.height / 2 + dy, {
      steps: 10,
      stepMs: 14,
    });
    await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, short3.id, { timeout: 4000 });
    assert((await page.textContent("#undoLabel"))?.includes(expectText), `short 3-opt ${dir} swipe committed (${expectText})`);
    await undoAndWait(page, short3.id);
  }

  await gotoCard(page, short4.id);
  const ms4 = await getScrollMetrics(page);
  assert.equal(ms4.overflow, "false", "short 4-opt card stays data-overflow=false");
  for (const [dir, dx, dy, expectText] of [
    ["up", 0, -130, "コンパクト"],
    ["down", 0, 130, "自動調整"],
    ["right", 130, 0, "標準"],
    ["left", -130, 0, "ゆったり"],
  ] as const) {
    await touchDrag(cdp, ms4.rect.x + ms4.rect.width / 2, ms4.rect.y + ms4.rect.height / 2, ms4.rect.x + ms4.rect.width / 2 + dx, ms4.rect.y + ms4.rect.height / 2 + dy, {
      steps: 10,
      stepMs: 14,
    });
    await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, short4.id, { timeout: 4000 });
    assert((await page.textContent("#undoLabel"))?.includes(expectText), `short 4-opt ${dir} swipe committed (${expectText})`);
    await undoAndWait(page, short4.id);
  }

  // --- D. Nested horizontal media strip inside data-overflow="true" card ---
  await gotoCard(page, longStrip.id);
  const stripMetrics = await page.evaluate(() => {
    const strip = document.querySelector<HTMLElement>("#card .card-media-strip")!;
    const r = strip.getBoundingClientRect();
    return {
      overflow: (document.getElementById("card") as HTMLElement).dataset.overflow,
      scrollWidth: strip.scrollWidth,
      clientWidth: strip.clientWidth,
      touchAction: getComputedStyle(strip).touchAction,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  });
  assert.equal(stripMetrics.overflow, "true", "longStrip enters overflow mode");
  assert.equal(stripMetrics.touchAction, "pan-x", "nested media strip keeps touch-action: pan-x");
  assert(stripMetrics.scrollWidth > stripMetrics.clientWidth + 20, "media strip overflows horizontally");
  await touchDrag(
    cdp,
    stripMetrics.rect.x + stripMetrics.rect.width * 0.8,
    stripMetrics.rect.y + stripMetrics.rect.height / 2,
    stripMetrics.rect.x + stripMetrics.rect.width * 0.2,
    stripMetrics.rect.y + stripMetrics.rect.height / 2,
    { steps: 10, stepMs: 16 },
  );
  await sleep(140);
  const stripAfter = await page.evaluate(() => ({
    cardId: (document.getElementById("card") as HTMLElement).dataset.cardId,
    scrollLeft: document.querySelector<HTMLElement>("#card .card-media-strip")?.scrollLeft ?? 0,
  }));
  assert.equal(stripAfter.cardId, longStrip.id, "horizontal drag on media strip does not swipe the card");
  assert(stripAfter.scrollLeft > 20, `media strip scrolled horizontally (scrollLeft=${stripAfter.scrollLeft})`);

  // --- E. P1-1 Regressions: boundary swipe-y reverse-to-scroll (Cases A, B, C) ---
  // E1. Case A: unread long 3-opt card at scrollTop=0 -> +10px downward thumb roll then -130px upward read
  await gotoCard(page, long3.id);
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(80);
  const m3CaseA = await getScrollMetrics(page);
  const cx3A = m3CaseA.rect.x + m3CaseA.rect.width / 2;
  const startY3A = m3CaseA.rect.y + m3CaseA.rect.height * 0.55;
  await touchPath(cdp, [
    { x: cx3A, y: startY3A },
    { x: cx3A, y: startY3A + 10, steps: 2, stepMs: 14 },
    { x: cx3A, y: startY3A + 10 - 130, steps: 10, stepMs: 14 },
  ]);
  await sleep(180);
  const afterCaseA = await getScrollMetrics(page);
  assert.equal(afterCaseA.cardId, long3.id, "P1-1 Case A: +10px down roll then -130px up must NOT commit ↑");
  assert(afterCaseA.scrollTop > 60, `P1-1 Case A: body scrolled cleanly (scrollTop=${afterCaseA.scrollTop})`);

  // E2. Case B: long 4-opt card at scrollTop=0 -> +25px ↓ preview then pull back up to scroll body
  await gotoCard(page, long4.id);
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(80);
  const m4CaseB = await getScrollMetrics(page);
  const cx4B = m4CaseB.rect.x + m4CaseB.rect.width / 2;
  const startY4B = m4CaseB.rect.y + m4CaseB.rect.height * 0.5;
  await touchPath(cdp, [
    { x: cx4B, y: startY4B },
    { x: cx4B, y: startY4B + 25, steps: 3, stepMs: 14 },
    { x: cx4B, y: startY4B - 110, steps: 10, stepMs: 14 },
  ]);
  await sleep(180);
  const afterCaseB = await getScrollMetrics(page);
  const spotHiddenB = await page.evaluate(() => (document.getElementById("spotlight") as HTMLElement).hidden);
  assert.equal(afterCaseB.cardId, long4.id, "P1-1 Case B: ↓ preview pulled back up must NOT commit ↑");
  assert.equal(spotHiddenB, true, "P1-1 Case B: spotlight hidden after scroll recovery");
  assert(afterCaseB.scrollTop > 60, `P1-1 Case B: body scrolled downward (scrollTop=${afterCaseB.scrollTop})`);

  // E3. Case C: long 4-opt card at bottom -> -25px ↑ preview then pull back down to scroll upward
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(80);
  const m4CaseC = await getScrollMetrics(page);
  const bottomTop = m4CaseC.scrollTop;
  assert(bottomTop > 120, `P1-1 Case C: long4 at bottom (scrollTop=${bottomTop})`);
  await touchPath(cdp, [
    { x: cx4B, y: startY4B },
    { x: cx4B, y: startY4B - 25, steps: 3, stepMs: 14 },
    { x: cx4B, y: startY4B + 110, steps: 10, stepMs: 14 },
  ]);
  await sleep(180);
  const afterCaseC = await getScrollMetrics(page);
  const spotHiddenC = await page.evaluate(() => (document.getElementById("spotlight") as HTMLElement).hidden);
  assert.equal(afterCaseC.cardId, long4.id, "P1-1 Case C: ↑ preview pulled back down must NOT commit ↓");
  assert.equal(spotHiddenC, true, "P1-1 Case C: spotlight hidden after scroll recovery");
  assert(afterCaseC.scrollTop < bottomTop - 60, `P1-1 Case C: body scrolled upward (${afterCaseC.scrollTop} < ${bottomTop - 60})`);

  // --- F. P1-2 Regression: tapping during momentum coasting stops scroll without triggering [data-tap] ---
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = Math.max(0, sc.scrollHeight - sc.clientHeight - 260);
  });
  await sleep(80);
  const selBeforeCoast = await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null);
  assert.equal(selBeforeCoast, "right", "P1-2: initial selected option is right");
  // Fast upward flick launches momentum coasting toward bottom while option rows pass under thumb
  await touchDrag(cdp, cx4B, m4CaseB.rect.y + m4CaseB.rect.height * 0.72, cx4B, m4CaseB.rect.y + m4CaseB.rect.height * 0.48, {
    steps: 3,
    stepMs: 10,
  });
  await sleep(24);
  const midCoastState = await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    const sr = sc.getBoundingClientRect();
    const opt = document.querySelector<HTMLElement>('#card .opt[data-dir="left"]');
    const r = opt?.getBoundingClientRect();
    return {
      scrollTop: sc.scrollTop,
      maxScroll: Math.max(0, sc.scrollHeight - sc.clientHeight),
      optRect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
      scRect: { top: sr.top, bottom: sr.bottom },
    };
  });
  assert(midCoastState.optRect, "P1-2: unselected left option visible during coast");
  assert(
    midCoastState.scrollTop < midCoastState.maxScroll - 5,
    `P1-2: scroller still has room and is coasting (${midCoastState.scrollTop} / ${midCoastState.maxScroll})`,
  );
  const tapOptX = midCoastState.optRect.x + midCoastState.optRect.width / 2;
  const tapOptY = Math.min(
    midCoastState.scRect.bottom - 10,
    Math.max(midCoastState.scRect.top + 10, midCoastState.optRect.y + midCoastState.optRect.height / 2),
  );
  await touchTap(cdp, tapOptX, tapOptY);
  const scrollRightAfterStop = (await getScrollMetrics(page)).scrollTop;
  await sleep(160);
  const scrollSettledAfterStop = (await getScrollMetrics(page)).scrollTop;
  const selAfterCoastStop = await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null);
  assert.equal(await currentCardId(page), long4.id, "P1-2: coast-stop tap keeps card");
  assert.equal(selAfterCoastStop, "right", `P1-2: coast-stop tap must NOT switch selection (got ${selAfterCoastStop})`);
  assert(
    Math.abs(scrollSettledAfterStop - scrollRightAfterStop) < 2,
    `P1-2: coasting stopped immediately on tap (${scrollRightAfterStop} -> ${scrollSettledAfterStop})`,
  );
  // Follow-up normal tap after coasting stopped MUST select left option cleanly
  const leftBoxAfterStop = await page.locator('#card .opt[data-dir="left"]').boundingBox();
  assert(leftBoxAfterStop, "P1-2: left option visible after stop");
  await touchTap(cdp, leftBoxAfterStop.x + leftBoxAfterStop.width / 2, leftBoxAfterStop.y + leftBoxAfterStop.height / 2);
  await sleep(120);
  const selAfterNormalTap = await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null);
  assert.equal(selAfterNormalTap, "left", "P1-2: normal tap after coast stop selects option");
  // Restore right selection and also verify coast-stop tap on .card-media does NOT open fullscreen
  const rightBox = await page.locator('#card .opt[data-dir="right"]').boundingBox();
  assert(rightBox, "P1-2: right option visible to restore selection");
  await touchTap(cdp, rightBox.x + rightBox.width / 2, rightBox.y + rightBox.height / 2);
  await sleep(100);
  const selRestoredRight = await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null);
  assert.equal(selRestoredRight, "right", "P1-2: right option selection restored before media coast test");
  const mediaStart = await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
    const sr = sc.getBoundingClientRect();
    const mr = document.querySelector<HTMLElement>("#card [data-testid=card-media]")?.getBoundingClientRect();
    return {
      scTop: sr.top,
      scBottom: sr.bottom,
      mediaTopInContent: mr ? mr.top - sr.top : -1,
      mediaHeight: mr ? mr.height : 0,
      mediaX: mr ? mr.x : 0,
      mediaWidth: mr ? mr.width : 0,
    };
  });
  assert(mediaStart.mediaHeight >= 40, `P1-2: .card-media rendered with non-trivial height (${mediaStart.mediaHeight})`);
  // Position .card-media cleanly in view, then launch a short fast upward flick so coasting is active while .card-media remains tappable.
  // Coasting decays (x0.94 per 16 ms) below COAST_TAP_SUPPRESS_VELOCITY (0.15 px/ms), so under heavy host load the tap can land after
  // suppression ended — where opening fullscreen is the correct behaviour. A page-side probe (window capture listeners, which run before
  // pointer.ts) mirrors pointer.ts `scrollVelocity` on the flick's pointer samples, decays that release velocity by the wall-clock time to
  // the tap's pointerdown (conservative: pointer.ts caps each frame's decay dt at 32 ms), and checks the coast is still moving.
  // The no-fullscreen assertion is only evaluated on an attempt confirmed that way; unconfirmed attempts are retried.
  await page.evaluate(() => {
    type Down = { pred: number; release: number; elapsed: number; onMedia: boolean };
    const probe = {
      ptr: [] as Array<{ y: number; t: number }>,
      upT: -1,
      release: 0,
      down: null as null | Down,
    };
    (window as any).__p12CoastProbe = probe;
    const active = () => (window as any).__p12CoastProbe === probe;
    // Same formula as pointer.ts scrollVelocity(): anchor on the newest sample at least 60 ms before release.
    const velocity = (samples: Array<{ y: number; t: number }>, endY: number, endT: number) => {
      if (samples.length < 2) return 0;
      if (endT - samples[samples.length - 1]!.t > 80) return 0;
      let anchor = samples[0]!;
      for (let i = samples.length - 1; i >= 0; i--) {
        anchor = samples[i]!;
        if (endT - anchor.t >= 60) break;
      }
      const dt = endT - anchor.t;
      return dt > 0 ? (endY - anchor.y) / dt : 0;
    };
    window.addEventListener(
      "pointerdown",
      (e) => {
        if (!active() || probe.down) return;
        if (probe.upT < 0) {
          probe.ptr = [{ y: e.clientY, t: e.timeStamp }];
          return;
        }
        const elapsed = e.timeStamp - probe.upT;
        const onMedia = !!(e.target as Element | null)?.closest?.("#card [data-testid=card-media]");
        probe.down = { pred: probe.release * Math.pow(0.94, elapsed / 16), release: probe.release, elapsed, onMedia };
      },
      { capture: true },
    );
    window.addEventListener(
      "pointermove",
      (e) => {
        if (active() && probe.upT < 0 && probe.ptr.length > 0) probe.ptr.push({ y: e.clientY, t: e.timeStamp });
      },
      { capture: true },
    );
    window.addEventListener(
      "pointerup",
      (e) => {
        if (!active() || probe.upT >= 0 || probe.ptr.length === 0) return;
        probe.upT = e.timeStamp;
        probe.release = Math.abs(velocity(probe.ptr, e.clientY, e.timeStamp));
      },
      { capture: true },
    );
  });
  const P12_MEDIA_MAX_ATTEMPTS = 5; // retries only cover load-delayed taps that land after the coast ended (see probe above)
  const P12_CONFIRM_VELOCITY = 0.18; // 20% margin above COAST_TAP_SUPPRESS_VELOCITY (0.15)
  let mediaCoastConfirmed = false;
  const mediaAttemptLog: string[] = [];
  for (let attempt = 1; attempt <= P12_MEDIA_MAX_ATTEMPTS && !mediaCoastConfirmed; attempt++) {
    await page.evaluate((topOffset) => {
      const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
      sc.scrollTop = Math.max(0, topOffset);
      const probe = (window as any).__p12CoastProbe;
      probe.down = null;
      probe.upT = -1;
      probe.ptr = [];
      probe.release = 0;
    }, mediaStart.mediaTopInContent);
    await sleep(60);
    // .card-media sits at the top of the scroller (~1 short flick tall), so the tap is dispatched straight after the flick's touchEnd
    // without an intermediate page round-trip, aimed 8 px below the scroller top where the media stays until it scrolls past.
    // Flick: hold ~40 ms, then one 24 px move immediately followed by touchEnd, so pointer.ts scrollVelocity (anchor >= 60 ms back) sees
    // ~0.4 px/ms — well above the 0.15 suppress threshold — while the content only travels a short distance.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: Math.round(cx4B), y: Math.round(m4CaseB.rect.y + 260), id: 1 }] });
    await sleep(40);
    await Promise.all([
      cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: Math.round(cx4B), y: Math.round(m4CaseB.rect.y + 236), id: 1 }] }),
      cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }),
    ]);
    await touchTap(cdp, mediaStart.mediaX + mediaStart.mediaWidth / 2, mediaStart.scTop + 8);
    const mediaScrollRightAfter = (await getScrollMetrics(page)).scrollTop;
    await sleep(160);
    const mediaScrollSettled = (await getScrollMetrics(page)).scrollTop;
    const down = await page.evaluate(
      () => (window as any).__p12CoastProbe.down as null | { pred: number; release: number; elapsed: number; onMedia: boolean },
    );
    assert(down, "P1-2: coast probe recorded the media tap's pointerdown");
    const fsHidden = await page.evaluate(() => (document.getElementById("fs") as HTMLElement).hidden);
    mediaAttemptLog.push(
      `#${attempt} release=${down.release.toFixed(3)} elapsed=${down.elapsed.toFixed(0)}ms pred=${down.pred.toFixed(3)} onMedia=${down.onMedia} fsHidden=${fsHidden}`,
    );
    if (down.pred >= P12_CONFIRM_VELOCITY && down.onMedia) {
      mediaCoastConfirmed = true;
      assert(
        Math.abs(mediaScrollSettled - mediaScrollRightAfter) < 2,
        `P1-2: coast-stop tap on .card-media halted coasting (${mediaScrollRightAfter} -> ${mediaScrollSettled})`,
      );
      assert.equal(fsHidden, true, `P1-2: coast-stop tap on .card-media must NOT open fullscreen (${mediaAttemptLog.join("; ")})`);
    } else if (!fsHidden) {
      // Coast had already decayed (host load) before the tap: a plain media tap legitimately opens fullscreen — close and retry.
      await page.locator("[data-testid=fs-close-btn]").click();
      await page.waitForSelector("#fs[hidden]", { state: "attached", timeout: 4000 });
    }
  }
  await page.evaluate(() => {
    (window as any).__p12CoastProbe = null;
  });
  assert(mediaCoastConfirmed, `P1-2: could not land a media tap while coasting above the suppress threshold (${mediaAttemptLog.join("; ")})`);
  console.log(`P1-2 media coast-stop tap: ${mediaAttemptLog.join("; ")}`);

  // --- G. P1-3 Regressions: multi-touch guard & per-pointer downTarget isolation ---
  // G1. Finger 1 scrolling .card-scroll while Finger 2 drags right on area outside .card-scroll
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(80);
  const gapPoint = await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>("#card .card-bottom-row");
    const sw = document.querySelector<HTMLElement>("#card .card-in-switcher");
    const cb = document.querySelector<HTMLElement>("#card .card-confirm-bar");
    if (row && sw && cb) {
      const sr = sw.getBoundingClientRect();
      const cr = cb.getBoundingClientRect();
      const x = (sr.right + cr.left) / 2;
      const y = (sr.top + sr.bottom) / 2;
      const hit = document.elementFromPoint(x, y) as HTMLElement | null;
      if (hit && hit.closest("#card") && !hit.closest(".card-scroll")) return { x, y };
    }
    const head = document.querySelector<HTMLElement>("#card .card-head")!;
    const hr = head.getBoundingClientRect();
    return { x: hr.x + hr.width / 2, y: hr.y + hr.height / 2 };
  });
  const f1X = Math.round(cx4B);
  const f1Y0 = Math.round(m4CaseB.rect.y + m4CaseB.rect.height * 0.65);
  const f1Y1 = f1Y0 - 75;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: f1X, y: f1Y0, id: 1 }] });
  for (let i = 1; i <= 5; i++) {
    await sleep(14);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: f1X, y: Math.round(f1Y0 + ((f1Y1 - f1Y0) * i) / 5), id: 1 }],
    });
  }
  // While Finger 1 stays down in scroll mode, Finger 2 drags right +120px on gap outside .card-scroll
  const gX0 = Math.round(gapPoint.x);
  const gY = Math.round(gapPoint.y);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: f1X, y: f1Y1, id: 1 },
      { x: gX0, y: gY, id: 2 },
    ],
  });
  for (let i = 1; i <= 6; i++) {
    await sleep(14);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        { x: f1X, y: f1Y1, id: 1 },
        { x: gX0 + i * 22, y: gY, id: 2 },
      ],
    });
  }
  await sleep(14);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [{ x: f1X, y: f1Y1, id: 1 }] });
  await sleep(14);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(160);
  const afterMultiScroll = await getScrollMetrics(page);
  assert.equal(afterMultiScroll.cardId, long4.id, "P1-3(a): 2nd finger outside .card-scroll must NOT commit card while 1st finger scrolls");
  assert(afterMultiScroll.scrollTop > 40, `P1-3(a): 1st finger scroll preserved (scrollTop=${afterMultiScroll.scrollTop})`);

  // G2. Finger 1 presses opt-up while Finger 2 taps opt-left, then Finger 1 releases -> ONLY opt-up selected
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(100);
  const rightBoxG2 = await page.locator('#card .opt[data-dir="right"]').boundingBox();
  assert(rightBoxG2, "P1-3(b): right option visible");
  await touchTap(cdp, rightBoxG2.x + rightBoxG2.width / 2, rightBoxG2.y + rightBoxG2.height / 2);
  await sleep(100);
  const upBoxG2 = await page.locator('#card .opt[data-dir="up"]').boundingBox();
  const leftBoxG2 = await page.locator('#card .opt[data-dir="left"]').boundingBox();
  assert(upBoxG2 && leftBoxG2, "P1-3(b): opt-up and opt-left visible");
  const uX = Math.round(upBoxG2.x + upBoxG2.width / 2);
  const uY = Math.round(upBoxG2.y + upBoxG2.height / 2);
  const lX = Math.round(leftBoxG2.x + leftBoxG2.width / 2);
  const lY = Math.round(leftBoxG2.y + leftBoxG2.height / 2);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: uX, y: uY, id: 1 }] });
  await sleep(20);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: uX, y: uY, id: 1 },
      { x: lX, y: lY, id: 2 },
    ],
  });
  await sleep(20);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [{ x: uX, y: uY, id: 1 }] });
  await sleep(20);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(140);
  const selAfterMultiTap = await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null);
  assert.equal(selAfterMultiTap, "up", `P1-3(b): only opt-up must be selected, never clobbered to opt-left (got ${selAfterMultiTap})`);

  // --- H. P2-1 Regression: vertical drag on .inline-link, .card-link-pill, .code-summary, short .code-pre ---
  await gotoCard(page, longRich.id);
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(100);
  const mRich = await getScrollMetrics(page);
  assert.equal(mRich.overflow, "true", "P2-1: longRich enters overflow mode");
  // Observe link clicks without navigating away during tests
  await page.evaluate(() => {
    const win = window as unknown as { __p21LinkClicks?: number; __p21ClickBound?: boolean };
    win.__p21LinkClicks = 0;
    if (!win.__p21ClickBound) {
      win.__p21ClickBound = true;
      document.getElementById("card")!.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("a[href]")) {
          e.preventDefault();
          win.__p21LinkClicks = (win.__p21LinkClicks ?? 0) + 1;
        }
      });
    }
  });

  // H1. Vertical drag starting on .inline-link scrolls .card-scroll without firing click
  const inlineBox = await page.locator("#card a.inline-link").first().boundingBox();
  assert(inlineBox, "P2-1: .inline-link visible");
  await touchDrag(cdp, inlineBox.x + inlineBox.width / 2, inlineBox.y + inlineBox.height / 2, inlineBox.x + inlineBox.width / 2, inlineBox.y + inlineBox.height / 2 - 100, {
    steps: 10,
    stepMs: 16,
  });
  await sleep(160);
  const h1Metrics = await getScrollMetrics(page);
  const h1Clicks = await page.evaluate(() => (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks);
  assert.equal(h1Metrics.cardId, longRich.id, "P2-1: drag on .inline-link keeps card");
  assert(h1Metrics.scrollTop > 50, `P2-1: vertical drag on .inline-link scrolled .card-scroll (scrollTop=${h1Metrics.scrollTop})`);
  assert.equal(h1Clicks, 0, "P2-1: vertical drag on .inline-link fired 0 spurious clicks");

  // H2. Normal tap on .inline-link fires native click (after settling from H1 drag)
  await waitForScrollSettle(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#card .card-scroll")!.scrollTop = 0;
  });
  await sleep(80);
  const inlineBoxTap = await page.locator("#card a.inline-link").first().boundingBox();
  assert(inlineBoxTap, "P2-1: .inline-link visible for tap");
  await touchTap(cdp, inlineBoxTap.x + inlineBoxTap.width / 2, inlineBoxTap.y + inlineBoxTap.height / 2);
  await sleep(100);
  const h2Clicks = await page.evaluate(() => (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks);
  assert.equal(h2Clicks, 1, `P2-1: normal tap on .inline-link fires click (got ${h2Clicks})`);

  // H3. Vertical drag on .card-link-pill scrolls .card-scroll without click; horizontal drag on .card-links scrolls strip horizontally
  const pillBox = await page.locator("#card a.card-link-pill").first().boundingBox();
  assert(pillBox, "P2-1: .card-link-pill visible");
  await touchDrag(cdp, pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2, pillBox.x + pillBox.width / 2, pillBox.y + pillBox.height / 2 - 100, {
    steps: 10,
    stepMs: 16,
  });
  await sleep(160);
  const h3Scroll = (await getScrollMetrics(page)).scrollTop;
  const h3Clicks = await page.evaluate(() => (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks);
  assert(h3Scroll > 50, `P2-1: vertical drag on .card-link-pill scrolled .card-scroll (scrollTop=${h3Scroll})`);
  assert.equal(h3Clicks, 1, "P2-1: vertical drag on .card-link-pill fired 0 spurious clicks");

  await waitForScrollSettle(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#card .card-scroll")!.scrollTop = 0;
  });
  await sleep(80);
  const linksBar = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>("#card .card-links")!;
    const r = el.getBoundingClientRect();
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, rect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  });
  assert(linksBar.scrollWidth > linksBar.clientWidth + 20, "P2-1: .card-links overflows horizontally");
  await touchDrag(
    cdp,
    linksBar.rect.x + linksBar.rect.width * 0.85,
    linksBar.rect.y + linksBar.rect.height / 2,
    linksBar.rect.x + linksBar.rect.width * 0.15,
    linksBar.rect.y + linksBar.rect.height / 2,
    { steps: 10, stepMs: 16 },
  );
  await sleep(140);
  const linksScrollLeft = await page.evaluate(() => document.querySelector<HTMLElement>("#card .card-links")!.scrollLeft);
  assert.equal(await currentCardId(page), longRich.id, "P2-1: horizontal drag on .card-links does not swipe card");
  assert(linksScrollLeft > 20, `P2-1: .card-links scrolled horizontally (scrollLeft=${linksScrollLeft})`);

  // H4. Vertical drag on .code-summary scrolls .card-scroll without toggling <details>; normal tap toggles <details>
  await waitForScrollSettle(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#card .card-scroll")!.scrollTop = 0;
  });
  await sleep(80);
  const detailsOpenBefore = await page.evaluate(() => (document.querySelector<HTMLDetailsElement>("#card .card-code-block")!).open);
  assert.equal(detailsOpenBefore, true, "P2-1: first code block starts open");
  const summaryBox = await page.locator("#card .card-code-block .code-summary").first().boundingBox();
  assert(summaryBox, "P2-1: .code-summary visible");
  await touchDrag(cdp, summaryBox.x + summaryBox.width / 2, summaryBox.y + summaryBox.height / 2, summaryBox.x + summaryBox.width / 2, summaryBox.y + summaryBox.height / 2 - 100, {
    steps: 10,
    stepMs: 16,
  });
  await sleep(160);
  const h4Scroll = (await getScrollMetrics(page)).scrollTop;
  const detailsOpenAfterDrag = await page.evaluate(() => (document.querySelector<HTMLDetailsElement>("#card .card-code-block")!).open);
  assert(h4Scroll > 50, `P2-1: vertical drag on .code-summary scrolled .card-scroll (scrollTop=${h4Scroll})`);
  assert.equal(detailsOpenAfterDrag, true, "P2-1: vertical drag on .code-summary must NOT toggle <details>");

  await waitForScrollSettle(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#card .card-scroll")!.scrollTop = 0;
  });
  await sleep(80);
  const summaryBoxTap = await page.locator("#card .card-code-block .code-summary").first().boundingBox();
  assert(summaryBoxTap, "P2-1: .code-summary visible for tap");
  await touchTap(cdp, summaryBoxTap.x + summaryBoxTap.width / 2, summaryBoxTap.y + summaryBoxTap.height / 2);
  await sleep(100);
  assert.equal(await page.evaluate(() => (document.querySelector<HTMLDetailsElement>("#card .card-code-block")!).open), false, "P2-1: normal tap on .code-summary closes <details>");
  await touchTap(cdp, summaryBoxTap.x + summaryBoxTap.width / 2, summaryBoxTap.y + summaryBoxTap.height / 2);
  await sleep(100);
  assert.equal(await page.evaluate(() => (document.querySelector<HTMLDetailsElement>("#card .card-code-block")!).open), true, "P2-1: second normal tap re-opens <details>");

  // H5. Vertical drag on short .code-pre (no vertical overflow) scrolls .card-scroll
  await waitForScrollSettle(page);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#card .card-scroll")!.scrollTop = 0;
  });
  await sleep(80);
  const shortPreInfo = await page.evaluate(() => {
    const pre = document.querySelector<HTMLElement>("#card .card-code-block .code-pre")!;
    const r = pre.getBoundingClientRect();
    return {
      scrollY: pre.dataset.scrollY,
      touchAction: getComputedStyle(pre).touchAction,
      overflowY: pre.scrollHeight - pre.clientHeight,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  });
  assert.equal(shortPreInfo.scrollY, "false", `P2-1: short .code-pre marks data-scroll-y=false (overflowY=${shortPreInfo.overflowY})`);
  assert.equal(shortPreInfo.touchAction, "pan-x", "P2-1: short .code-pre uses touch-action: pan-x");
  await touchDrag(
    cdp,
    shortPreInfo.rect.x + shortPreInfo.rect.width / 2,
    shortPreInfo.rect.y + shortPreInfo.rect.height / 2,
    shortPreInfo.rect.x + shortPreInfo.rect.width / 2,
    shortPreInfo.rect.y + shortPreInfo.rect.height / 2 - 100,
    { steps: 10, stepMs: 16 },
  );
  await waitForScrollSettle(page);
  const h5Scroll = (await getScrollMetrics(page)).scrollTop;
  assert(h5Scroll > 50, `P2-1: vertical drag on short .code-pre scrolled .card-scroll (scrollTop=${h5Scroll})`);

  // H6. Tall & wide .code-pre preserves its own internal vertical AND horizontal scroll
  const secondSummary = page.locator("#card .card-code-block .code-summary").nth(1);
  await secondSummary.scrollIntoViewIfNeeded();
  await sleep(60);
  const sum2Box = await secondSummary.boundingBox();
  assert(sum2Box, "P2-1: second code block summary visible");
  await touchTap(cdp, sum2Box.x + sum2Box.width / 2, sum2Box.y + sum2Box.height / 2);
  await sleep(140);
  const tallPre = page.locator("#card .card-code-block .code-pre").nth(1);
  await tallPre.scrollIntoViewIfNeeded();
  await sleep(100);
  const tallInfo = await page.evaluate(() => {
    const pre = document.querySelectorAll<HTMLElement>("#card .card-code-block .code-pre")[1]!;
    const r = pre.getBoundingClientRect();
    return {
      scrollY: pre.dataset.scrollY,
      scrollHeight: pre.scrollHeight,
      clientHeight: pre.clientHeight,
      scrollWidth: pre.scrollWidth,
      clientWidth: pre.clientWidth,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  });
  assert.equal(tallInfo.scrollY, "true", "P2-1: tall .code-pre marks data-scroll-y=true");
  assert(tallInfo.scrollHeight > tallInfo.clientHeight + 40, "P2-1: tall .code-pre overflows vertically");
  assert(tallInfo.scrollWidth > tallInfo.clientWidth + 40, "P2-1: wide .code-pre overflows horizontally");
  await touchDrag(
    cdp,
    tallInfo.rect.x + tallInfo.rect.width / 2,
    tallInfo.rect.y + tallInfo.rect.height * 0.75,
    tallInfo.rect.x + tallInfo.rect.width / 2,
    tallInfo.rect.y + tallInfo.rect.height * 0.25,
    { steps: 10, stepMs: 16 },
  );
  await sleep(140);
  await touchDrag(
    cdp,
    tallInfo.rect.x + tallInfo.rect.width * 0.8,
    tallInfo.rect.y + tallInfo.rect.height / 2,
    tallInfo.rect.x + tallInfo.rect.width * 0.2,
    tallInfo.rect.y + tallInfo.rect.height / 2,
    { steps: 10, stepMs: 16 },
  );
  await sleep(140);
  const tallAfter = await page.evaluate(() => {
    const pre = document.querySelectorAll<HTMLElement>("#card .card-code-block .code-pre")[1]!;
    return { scrollTop: pre.scrollTop, scrollLeft: pre.scrollLeft };
  });
  assert(tallAfter.scrollTop > 20, `P2-1: tall .code-pre scrolled internally vertically (scrollTop=${tallAfter.scrollTop})`);
  assert(tallAfter.scrollLeft > 20, `P2-1: wide .code-pre scrolled internally horizontally (scrollLeft=${tallAfter.scrollLeft})`);

  // --- I. R2-P1-1 Regression: external scrollTop reset terminates coast & fast coast still suppresses tap ---
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
    (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks = 0;
  });
  await sleep(80);
  // I1. Fast downward-scroll flick -> immediately reset sc.scrollTop = 0 -> coast stops & tap on .inline-link fires click cleanly
  const mRichR2 = await getScrollMetrics(page);
  const cxRich = mRichR2.rect.x + mRichR2.rect.width / 2;
  await touchDrag(cdp, cxRich, mRichR2.rect.y + mRichR2.rect.height * 0.72, cxRich, mRichR2.rect.y + mRichR2.rect.height * 0.32, {
    steps: 4,
    stepMs: 12,
  });
  await sleep(30);
  assert((await getScrollMetrics(page)).scrollTop > 80, "R2-P1-1(I1): fast flick scrolled longRich");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#card .card-scroll")!.scrollTop = 0;
  });
  await sleep(60);
  const topAfterReset = (await getScrollMetrics(page)).scrollTop;
  assert(topAfterReset < 2, `R2-P1-1(I1): external scrollTop=0 stopped coasting (scrollTop=${topAfterReset})`);
  const inlineBoxI1 = await page.locator("#card a.inline-link").first().boundingBox();
  assert(inlineBoxI1, "R2-P1-1(I1): .inline-link visible after reset");
  await touchTap(cdp, inlineBoxI1.x + inlineBoxI1.width / 2, inlineBoxI1.y + inlineBoxI1.height / 2);
  await sleep(100);
  const clicksAfterReset = await page.evaluate(() => (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks);
  assert.equal(clicksAfterReset, 1, `R2-P1-1(I1): tap on .inline-link after external scrollTop=0 fires click (got ${clicksAfterReset})`);

  // I2. High-speed coasting tap on .inline-link STILL suppresses click (R1 P1-2 preserved)
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 260;
    (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks = 0;
  });
  await sleep(60);
  // Fast downward finger drag scrolls content UP toward top so .inline-link comes under finger while coasting fast
  await touchDrag(cdp, cxRich, mRichR2.rect.y + mRichR2.rect.height * 0.35, cxRich, mRichR2.rect.y + mRichR2.rect.height * 0.58, {
    steps: 3,
    stepMs: 10,
  });
  await sleep(20);
  const midLinkCoast = await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    const sr = sc.getBoundingClientRect();
    const link = document.querySelector<HTMLElement>("#card a.inline-link");
    const r = link?.getBoundingClientRect();
    return {
      scrollTop: sc.scrollTop,
      rect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
      scTop: sr.top,
      scBottom: sr.bottom,
    };
  });
  if (midLinkCoast.scrollTop > 10 && midLinkCoast.rect && midLinkCoast.rect.y >= midLinkCoast.scTop + 4 && midLinkCoast.rect.y + midLinkCoast.rect.height <= midLinkCoast.scBottom - 4) {
    await touchTap(cdp, midLinkCoast.rect.x + midLinkCoast.rect.width / 2, midLinkCoast.rect.y + midLinkCoast.rect.height / 2);
    await sleep(120);
    const clicksDuringFastCoast = await page.evaluate(() => (window as unknown as { __p21LinkClicks: number }).__p21LinkClicks);
    assert.equal(clicksDuringFastCoast, 0, `R2-P1-1(I2): fast coast stop-tap on .inline-link suppresses click (got ${clicksDuringFastCoast})`);
  }

  // --- J. R2-P1-2 Regression: pending press during in-flight /api/queue -> cardEl.replaceChildren() + release at (15, 15) ---
  await gotoCard(page, long4.id);
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(100);
  // Ensure initial selection is right
  const rightBoxJ = await page.locator('#card .opt[data-dir="right"]').boundingBox();
  assert(rightBoxJ, "R2-P1-2: right option visible");
  await touchTap(cdp, rightBoxJ.x + rightBoxJ.width / 2, rightBoxJ.y + rightBoxJ.height / 2);
  await sleep(120);
  assert.equal(
    await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null),
    "right",
    "R2-P1-2: initial selection is right",
  );

  // Hold ALL /api/queue responses until finger is down so SSE + refreshQueue cannot race ahead of touchStart
  let releaseQueueFetch: (() => void) | null = null;
  let queueInterceptedResolve: (() => void) | null = null;
  let queueGateOpen = false;
  const queueIntercepted = new Promise<void>((r) => {
    queueInterceptedResolve = r;
  });
  const queueGate = new Promise<void>((r) => {
    releaseQueueFetch = () => {
      queueGateOpen = true;
      r();
    };
  });
  await page.route("**/api/queue*", async (route) => {
    queueInterceptedResolve?.();
    if (!queueGateOpen) await queueGate;
    await route.continue();
  });

  // Add a fresh card to inbox so the in-flight refresh changes filteredPosition() and triggers cardEl.replaceChildren()
  inbox.create({
    title: "R2-P1-2 同期到着テストカード",
    agent: "ReleaseBot",
    question: "インフライト同期テスト用の追加カードです。",
    body: "キュー件数変化を発生させます。",
    options: [{ label: "確認", recommended: true }, { label: "保留" }],
  } as any);

  // Start in-flight /api/queue fetch via refresh button, let railPrefs sync settle, THEN capture live .opt before touchStart
  await page.locator("#refreshQueue").click();
  await queueIntercepted;
  await sleep(60);

  await page.evaluate(() => {
    const opt = document.querySelector<HTMLElement>('#card .opt[data-dir="left"]');
    (window as unknown as { __r2p12OldOpt?: HTMLElement | null }).__r2p12OldOpt = opt;
  });
  const leftBoxJ = await page.locator('#card .opt[data-dir="left"]').boundingBox();
  assert(leftBoxJ, "R2-P1-2: left option visible before touchStart");

  // Put Finger 1 down on .opt[data-dir="left"] (pending mode: no setPointerCapture yet)
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: Math.round(leftBoxJ.x + leftBoxJ.width / 2), y: Math.round(leftBoxJ.y + leftBoxJ.height / 2), id: 1 }],
  });
  await sleep(25);
  assert.equal(
    await page.evaluate(() => (window as unknown as { __r2p12OldOpt?: HTMLElement | null }).__r2p12OldOpt?.isConnected === true),
    true,
    "R2-P1-2: old .opt is still connected when Finger 1 lands",
  );

  // Let /api/queue finish while Finger 1 is still down -> cardEl.replaceChildren() detaches old .opt
  releaseQueueFetch!();
  await page.waitForFunction(
    () => (window as unknown as { __r2p12OldOpt?: HTMLElement | null }).__r2p12OldOpt?.isConnected === false,
    undefined,
    { timeout: 5000 },
  );
  await sleep(30);

  // Move Finger 1 outside #card to (15, 15) and lift (touchEnd)
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: 15, y: 15, id: 1 }],
  });
  await sleep(16);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(120);
  await page.unroute("**/api/queue*");

  // Card must remain on long4 (no accidental commit on detached off-card release)
  assert.equal(await currentCardId(page), long4.id, "R2-P1-2: off-card release after replaceChildren must not commit card");

  // 1) Subsequent option tap MUST work (no arb/live deadlock)
  const leftBoxAfterJ = await page.locator('#card .opt[data-dir="left"]').boundingBox();
  assert(leftBoxAfterJ, "R2-P1-2: left option visible after rebuild");
  await touchTap(cdp, leftBoxAfterJ.x + leftBoxAfterJ.width / 2, leftBoxAfterJ.y + leftBoxAfterJ.height / 2);
  await sleep(120);
  const selAfterJTap = await page.evaluate(() => document.querySelector<HTMLElement>("#card .opt.is-selected")?.dataset.dir ?? null);
  assert.equal(selAfterJTap, "left", `R2-P1-2: option tap after replaceChildren + off-card release works (got ${selAfterJTap})`);

  // 2) #dockChat MUST open & close cleanly (pointerPressed must NOT be stuck true)
  await page.locator("#dockChat").click();
  await page.waitForFunction(() => (document.getElementById("agentDialog") as HTMLDialogElement | null)?.open === true, undefined, { timeout: 4000 });
  await page.locator("#agentClose").click();
  await page.waitForFunction(() => (document.getElementById("agentDialog") as HTMLDialogElement | null)?.open === false, undefined, { timeout: 4000 });
  await sleep(100);

  // 3) Subsequent +144px right swipe MUST commit card cleanly
  const m4AfterJ = await getScrollMetrics(page);
  await touchDrag(
    cdp,
    m4AfterJ.rect.x + m4AfterJ.rect.width / 2 - 60,
    m4AfterJ.rect.y + m4AfterJ.rect.height / 2,
    m4AfterJ.rect.x + m4AfterJ.rect.width / 2 + 84,
    m4AfterJ.rect.y + m4AfterJ.rect.height / 2,
    { steps: 10, stepMs: 14 },
  );
  await page.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  await undoAndWait(page, long4.id);

  // --- K. R3-P1-1 Regression: mobile touch M1 tap (.opt) & M1 swipe (.card-scroll) on same-card eventId update ---
  // Helper: intercept /api/queue, hold the first response until the finger is down, then mutate long4's eventId.
  const runMidPressEventIdSwap = async (
    nextEventId: string,
    startTouch: () => Promise<void>,
    finishTouch: () => Promise<void>,
  ) => {
    let releaseSwap: (() => void) | null = null;
    let swapInterceptedResolve: (() => void) | null = null;
    let swapGateOpen = false;
    const swapIntercepted = new Promise<void>((r) => {
      swapInterceptedResolve = r;
    });
    const swapGate = new Promise<void>((r) => {
      releaseSwap = () => {
        swapGateOpen = true;
        r();
      };
    });
    await page.route("**/api/queue*", async (route) => {
      swapInterceptedResolve?.();
      if (!swapGateOpen) await swapGate;
      const res = await route.fetch();
      const body = (await res.json()) as { cards?: Array<{ id?: string; eventId?: string }> };
      for (const c of body.cards ?? []) {
        if (c.id === long4.id) c.eventId = nextEventId;
      }
      await route.fulfill({ response: res, body: JSON.stringify(body) });
    });
    try {
      await page.evaluate(() => {
        const msgEl = document.getElementById("arenaMsg") as HTMLElement | null;
        if (msgEl) msgEl.textContent = "";
      });
      await page.locator("#refreshQueue").click();
      await swapIntercepted;
      await sleep(60);
      await startTouch();
      await sleep(25);
      releaseSwap!();
      await page.waitForFunction(
        (ev) => (document.getElementById("card")?.getAttribute("data-render-key") ?? "").includes(`|${ev}|`),
        nextEventId,
        { timeout: 5000 },
      );
      await sleep(30);
      await finishTouch();
      await sleep(200);
    } finally {
      await page.unroute("**/api/queue*");
    }
  };

  // K1. Mobile touch M1 tap on .opt: pressing .opt[data-dir="left"] when eventId updates shows "問いが更新されました" without selecting
  await gotoCard(page, long4.id);
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = sc.scrollHeight;
  });
  await sleep(100);
  const rightBoxK = await page.locator('#card .opt[data-dir="right"]').boundingBox();
  assert(rightBoxK, "R3-P1-1(K1): right option visible");
  await touchTap(cdp, rightBoxK.x + rightBoxK.width / 2, rightBoxK.y + rightBoxK.height / 2);
  await sleep(100);
  await runMidPressEventIdSwap(
    "evt-r3-m1-tap",
    async () => {
      const box = await page.locator('#card .opt[data-dir="left"]').boundingBox();
      assert(box, "R3-P1-1(K1): left option visible before touchStart");
      await page.evaluate(() => {
        (window as unknown as { __r3OldOpt?: HTMLElement | null }).__r3OldOpt = document.querySelector<HTMLElement>('#card .opt[data-dir="left"]');
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), id: 1 }],
      });
      assert.equal(
        await page.evaluate(() => (window as unknown as { __r3OldOpt?: HTMLElement | null }).__r3OldOpt?.isConnected === true),
        true,
        "R3-P1-1(K1): old .opt connected when Finger 1 lands",
      );
    },
    async () => {
      assert.equal(
        await page.evaluate(() => (window as unknown as { __r3OldOpt?: HTMLElement | null }).__r3OldOpt?.isConnected === false),
        true,
        "R3-P1-1(K1): old .opt detached by eventId swap",
      );
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    },
  );
  const k1State = await page.evaluate(() => ({
    cardId: (document.getElementById("card") as HTMLElement).dataset.cardId,
    toastHidden: (document.getElementById("undoToast") as HTMLElement).hidden,
    leftSelected: document.querySelector<HTMLElement>('#card .opt[data-dir="left"]')?.getAttribute("aria-selected"),
    msg: document.getElementById("arenaMsg")?.textContent ?? "",
  }));
  assert.equal(k1State.cardId, long4.id, "R3-P1-1(K1): M1 tap keeps card in view");
  assert.equal(k1State.toastHidden, true, "R3-P1-1(K1): M1 tap schedules no decision");
  assert.equal(k1State.leftSelected, "false", "R3-P1-1(K1): M1 tap does not select option on updated ask");
  assert(k1State.msg.includes("問いが更新されました"), `R3-P1-1(K1): M1 tap shows ask-updated notice (got: ${k1State.msg})`);

  // K2. Mobile touch M1 swipe on .card-scroll: pressing .card-scroll when eventId updates then swiping +160px right shows "問いが更新されました" without committing
  await page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>("#card .card-scroll")!;
    sc.scrollTop = 0;
  });
  await sleep(80);
  const m4K2 = await getScrollMetrics(page);
  const k2StartX = Math.round(m4K2.rect.x + m4K2.rect.width / 2 - 70);
  const k2Y = Math.round(m4K2.rect.y + m4K2.rect.height * 0.45);
  await runMidPressEventIdSwap(
    "evt-r3-m1-swipe",
    async () => {
      await page.evaluate(() => {
        (window as unknown as { __r3OldScroller?: HTMLElement | null }).__r3OldScroller = document.querySelector<HTMLElement>("#card .card-scroll");
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: k2StartX, y: k2Y, id: 1 }],
      });
      assert.equal(
        await page.evaluate(() => (window as unknown as { __r3OldScroller?: HTMLElement | null }).__r3OldScroller?.isConnected === true),
        true,
        "R3-P1-1(K2): old .card-scroll connected when Finger 1 lands",
      );
    },
    async () => {
      assert.equal(
        await page.evaluate(() => (window as unknown as { __r3OldScroller?: HTMLElement | null }).__r3OldScroller?.isConnected === false),
        true,
        "R3-P1-1(K2): old .card-scroll detached by eventId swap",
      );
      for (let i = 1; i <= 10; i++) {
        await sleep(14);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: Math.round(k2StartX + (160 * i) / 10), y: k2Y, id: 1 }],
        });
      }
      await sleep(14);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    },
  );
  const k2State = await page.evaluate(() => ({
    cardId: (document.getElementById("card") as HTMLElement).dataset.cardId,
    toastHidden: (document.getElementById("undoToast") as HTMLElement).hidden,
    msg: document.getElementById("arenaMsg")?.textContent ?? "",
  }));
  assert.equal(k2State.cardId, long4.id, "R3-P1-1(K2): M1 swipe keeps card in view");
  assert.equal(k2State.toastHidden, true, "R3-P1-1(K2): M1 swipe does not commit updated ask");
  assert(k2State.msg.includes("問いが更新されました"), `R3-P1-1(K2): M1 swipe shows ask-updated notice (got: ${k2State.msg})`);

  // Verify no deadlock after M1 tap & M1 swipe: #dockChat opens & closes cleanly
  await page.locator("#dockChat").click();
  await page.waitForFunction(() => (document.getElementById("agentDialog") as HTMLDialogElement | null)?.open === true, undefined, { timeout: 4000 });
  await page.locator("#agentClose").click();
  await page.waitForFunction(() => (document.getElementById("agentDialog") as HTMLDialogElement | null)?.open === false, undefined, { timeout: 4000 });
  await sleep(80);

  await cdp.detach();
  await ctx.close();

  // 2. Desktop (1280x800): mouse drag ↑ / ↓ and keyboard ArrowUp / ArrowDown on long card
  const dCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    serviceWorkers: "block",
  });
  const dPage = await dCtx.newPage();
  dPage.on("pageerror", (e) => pageErrors.push(`desktop: ${e.message}`));
  await dPage.goto(origin, { waitUntil: "domcontentloaded" });
  await dPage.waitForSelector("body[data-ready='1'] #card:visible");
  await sleep(200);
  await gotoCard(dPage, long4.id);
  const dBox = await dPage.locator("#card .card-scroll").boundingBox();
  assert(dBox, "desktop card-scroll visible");
  await dPage.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2);
  await dPage.mouse.down();
  await dPage.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2 - 130, { steps: 10 });
  await dPage.mouse.up();
  await dPage.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await dPage.textContent("#undoLabel"))?.includes("先行共有"), "desktop mouse ↑ drag committed option 3");
  await undoAndWait(dPage, long4.id);

  await dPage.keyboard.press("ArrowDown");
  await dPage.waitForFunction((id) => (document.getElementById("card") as HTMLElement | null)?.dataset.cardId !== id, long4.id, { timeout: 4000 });
  assert((await dPage.textContent("#undoLabel"))?.includes("見送り"), "desktop keyboard ArrowDown committed option 4");
  await undoAndWait(dPage, long4.id);
  await dCtx.close();

  // 3. Capture @2x Light & Dark screenshots for blind visual audit
  await captureShots(browser);

  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join("; ")}`);
  console.log("vertical-swipe E2E PASS (long 3-opt, long 4-opt, short 3/4-opt, high-DPR 2.625, strip, desktop, 8 @2x shots)");
} finally {
  await browser?.close();
  server.stop(true);
  rmSync(tempDir, { recursive: true, force: true });
}
