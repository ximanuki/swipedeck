// SANDBOX deck: 100% synthetic OSS demo asks illustrating every SWIPEDECK card shape
// (3-layer plain summary, irreversible hold-to-confirm, 6-item mixed multimedia, 2- and 4-step
// sequences, 2/3/4-option layouts and a multi-select checklist). Nothing here is ever sent anywhere.

import type { BotStatus, Card, MediaAsset } from "../shared/types";
import { mapItemToCard, type RawEvent, type RawItem } from "./orca-adapter";
import design103 from "./demo-asks/design-103.json";
import editorial100Seq from "./demo-asks/editorial-100-seq.json";
import editorial100 from "./demo-asks/editorial-100.json";
import ops14 from "./demo-asks/ops-14.json";
import release93 from "./demo-asks/release-93.json";
import multiSelect120 from "./demo-asks/multi-select-120.json";

interface DemoAsk {
  botName: string;
  item: RawItem;
  events: RawEvent[];
}

/** #93 as ReleaseBot would write it following docs/ASKING.md (4 options, irreversible demo + glossary). */
export const RELEASE_93_V2: DemoAsk = {
  botName: "ReleaseBot",
  item: { number: 93, title: "Sample CLI v0.2.0: ESM デュアルランタイム・2オリジン分離・CI チェック修正", status: "needs_you" },
  events: [
    {
      id: "sandbox-v2-93",
      kind: "commented",
      data: {
        ask: {
          context: [
            "決めること: Sample CLI 0.2.0 を今 npm に出すか、0.2.1 を待ってまとめて出すか",
            "止まっているもの: npm にログインしていないので、誰も公開できない",
            "安心材料: テスト 9 本中 8 本合格。残り 1 本は GitHub 側の Mac の空き不足で動かなかっただけ（コードの問題ではない）",
            "用語: npm＝JavaScript の部品を配る公開の置き場 ／ ENEEDAUTH＝npm にログインしていない状態 ／ OIDC＝パスワードなしで GitHub から公開できる仕組み",
            "",
            "（以下、原文）",
            String(release93.events[0]?.data.ask.context ?? ""),
          ].join("\n"),
          questions: [
            {
              prompt: "Sample CLI 0.2.0 を今 npm に出すか、0.2.1 を待ってまとめて出すか",
              options: [
                { label: "今 0.2.0 を出す", detail: "Bot: 落ちた 1 本を回し直して公開 ／ あなた: Mac で npm login（2 段階認証） ／ 戻せない（npm は一度使った版番号を二度と使えない）" },
                { label: "0.2.1 と一緒に出す", detail: "起きること: 仕上げ中の 0.2.1 が通ってから 1 回で公開。今日は出ない ／ あなた: そのときに npm login ／ 戻せる" },
                { label: "テストだけ回し直す", detail: "起きること: 公開は 9/9 が揃ってから改めて聞く ／ あなた: 何もしない ／ 戻せる" },
                { label: "ログイン不要の自動公開にする", detail: "起きること: 原文の「OIDC」。以後は GitHub から自動で公開 ／ あなた: npm のサイトで 1 回設定 ／ 戻せる" },
              ],
              recommended: 0,
            },
          ],
        },
      },
    },
  ],
};

/** #103 question 1 as DesignBot would write it: a visible layout change carrying 6 mixed media items. */
export const DESIGN_103_V2: DemoAsk = {
  botName: "DesignBot",
  item: { number: 103, title: "UI-42: デザインシステム標本ページの組版・余白最終確認", status: "needs_you" },
  events: [
    {
      id: "sandbox-v2-103",
      kind: "commented",
      data: {
        ask: {
          context: [
            "決めること: 公開の前に、説明文 4 か所も見出しと同じ「読みやすい組み方」にそろえるか",
            "止まっているもの: 決まるまで、デモの最終確認に進めない",
            "用語: .ed-prose＝コンポーネントの説明文の字間と行間を自動で整えるクラス",
            "",
            "（以下、原文）",
            String(design103.events[0]?.data.ask.context ?? ""),
          ].join("\n"),
          questions: [
            {
              prompt: "公開の前に、説明文 4 か所も見出しと同じ「読みやすい組み方」にそろえる？",
              options: [
                { label: "そろえる", detail: "起きること: 説明文の字間と行の詰まり方だけが変わる。文章も公開の日も変わらない ／ Bot: 10 分ほど ／ 戻せる" },
                { label: "今のまま進める", detail: "起きること: 見出しだけが組まれ、説明文は今の見た目のまま ／ 戻せる" },
              ],
              recommended: 0,
            },
          ],
        },
      },
    },
  ],
};

const DESIGN_103_MEDIA: MediaAsset[] = [
  {
    id: "sandbox-demo-screen-specimen",
    kind: "image",
    name: "demo-screen-specimen.png（今の画面・UI 標本）",
    aspect: 900 / 1125,
    mime: "image/png",
    url: "/api/sandbox-media/demo-screen-specimen",
  },
  {
    id: "sandbox-specimen-grid",
    kind: "svg",
    name: "specimen-grid.svg（本文揃え比較）",
    aspect: 16 / 9,
    mime: "image/svg+xml",
    url: "/api/sandbox-media/specimen-grid",
  },
  {
    id: "sandbox-specimen-kerning",
    kind: "svg",
    name: "specimen-kerning.svg（字間リズム測定）",
    aspect: 16 / 9,
    mime: "image/svg+xml",
    url: "/api/sandbox-media/specimen-kerning",
  },
  {
    id: "sandbox-specimen-contrast",
    kind: "image",
    name: "specimen-contrast.png（階調スケール標本）",
    aspect: 16 / 9,
    mime: "image/png",
    url: "/api/sandbox-media/specimen-contrast",
  },
  {
    id: "sandbox-demo-video",
    kind: "video",
    name: "demo-preview.mp4（スクロール挙動プレビュー）",
    aspect: 16 / 9,
    mime: "video/mp4",
    url: "/api/sandbox-media/demo-video",
  },
  {
    id: "sandbox-demo-audio",
    kind: "audio",
    name: "voice-brief.wav（読み上げ・確認メモ音声）",
    aspect: 16 / 9,
    mime: "audio/wav",
    url: "/api/sandbox-media/demo-audio",
  },
];

const DECK: Array<{ key: string; src: DemoAsk; media?: MediaAsset[] }> = [
  { key: "release-93-v2", src: RELEASE_93_V2 },
  { key: "release-93", src: release93 as DemoAsk },
  { key: "design-103-v2", src: DESIGN_103_V2, media: DESIGN_103_MEDIA },
  { key: "design-103", src: design103 as DemoAsk },
  { key: "ops-14", src: ops14 as DemoAsk },
  { key: "editorial-100", src: editorial100 as DemoAsk },
  { key: "editorial-100-seq", src: editorial100Seq as DemoAsk },
  { key: "multi-select-120", src: multiSelect120 as DemoAsk },
];

export const SANDBOX_BOTS: BotStatus[] = [
  { id: "sandbox-release", name: "ReleaseBot", paused: false, chats: 3, needsYou: 2, inProgress: 1, led: "needs-you" },
  { id: "sandbox-design", name: "DesignBot", paused: false, chats: 2, needsYou: 2, inProgress: 0, led: "needs-you" },
  { id: "sandbox-ops", name: "OpsBot", paused: false, chats: 4, needsYou: 1, inProgress: 1, led: "needs-you" },
  { id: "sandbox-editorial", name: "EditorialBot", paused: false, chats: 2, needsYou: 2, inProgress: 0, led: "needs-you" },
  { id: "sandbox-planner", name: "PlannerBot", paused: false, chats: 1, needsYou: 1, inProgress: 0, led: "needs-you" },
  { id: "sandbox-build", name: "BuildBot", paused: false, chats: 1, needsYou: 0, inProgress: 1, led: "in-progress" },
];

/** Fresh copies every call so a client can never mutate the shared deck. */
export function buildSandboxDeck(): Card[] {
  return DECK.map(({ key, src, media }) => {
    const card = mapItemToCard(src.botName, structuredClone(src.item), structuredClone(src.events), () => null);
    card.id = `sandbox:${key}`;
    card.source = "sandbox";
    if (media?.length) {
      card.media = media.map((m) => ({ ...m }));
      // A visible before/after question: two options plus the UI specimen media.
      if (card.kind === "ab-text" || card.kind === "confirm") card.kind = "ab-media";
    }
    return card;
  });
}
