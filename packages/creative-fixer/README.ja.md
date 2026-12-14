<div align="center">

<img src="docs/hero-ja.png" alt="UI Fixer v0.2.2 — ライブ UI への注釈・モーション途中停止・構造化プロンプト出力。フルページ表示、Space 長押しの移動、O キーの非表示キープ" width="100%" />

# UI Fixer

**UI・Web・スライド・PDF・文言の修正指示を、画面上で作るローカル注釈スタジオ。**<br />
スクリーンショット、画像に書き出したスライドや PDF のページ、HTML プロトタイプ、起動中の `localhost` アプリ（動きの途中を含む）に注釈を付け、Claude Code / Codex / Antigravity / Cursor / OpenCode Go 向けの構造化 Markdown・JSON・注釈入り画像・範囲クロップを出力します。

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2A7B67?style=flat-square&labelColor=0D1110" alt="MIT ライセンス" /></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%3E%3D_22.18-2A7B67?style=flat-square&labelColor=0D1110" alt="ランタイム: Node 22.18 以上" /></a>
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-%3E%3D_1.1-2A7B67?style=flat-square&labelColor=0D1110" alt="ランタイム: Bun 1.1 以上" /></a>
  <img src="https://img.shields.io/badge/Dependencies-0-2A7B67?style=flat-square&labelColor=0D1110" alt="外部依存ゼロ" />
  <img src="https://img.shields.io/badge/Bind-127.0.0.1_only-2A7B67?style=flat-square&labelColor=0D1110" alt="待受: 127.0.0.1 限定" />
  <img src="https://img.shields.io/badge/Platform-macOS_%2F_Windows_%2F_Linux-2A7B67?style=flat-square&labelColor=0D1110" alt="対応 OS: macOS / Windows / Linux" />
  <a href="README.md"><img src="https://img.shields.io/badge/UI-EN_%2F_JA-2A7B67?style=flat-square&labelColor=0D1110" alt="表示言語: 英語 / 日本語" /></a>
</p>

<p>
  <a href="README.md">English</a> | <strong>日本語</strong>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#クイックスタート">クイックスタート</a>
  &middot;
  <a href="#ライブ-html-とモーション確認">ライブ &amp; モーション確認</a>
  &middot;
  <a href="#要素の自動選択">要素スキーマ</a>
  &middot;
  <a href="#セキュリティとプライバシー">セキュリティ</a>
</p>

</div>

---

## 動作イメージ

<p align="center">
  <img src="docs/motion-demo.gif" alt="UI Fixer デモ: ライブ UI に注釈を 2 件付け、Space 長押しでグライド移動、目のボタンで注釈を隠しても一覧は維持、非表示のまま #3 を追加、表示に戻したあと 0.25x スロー再生と F キー停止で cubic-bezier(0.34, 1.56, 0.64, 1) を取得し、構造化プロンプトを出力" width="100%" />
</p>

<p align="center">
  <em>ライブ UI に注釈 &rarr; <code>Space</code> 長押しで、クリックせずにグライド移動 &rarr; <code>O</code> か目のボタンでキャンバス上の注釈を隠しても、一覧には全件が残る。非表示のまま追加した注釈は、その 1 件だけを表示 &rarr; 表示に戻す &rarr; <code>0.25x</code> スロー ＋ <code>F</code> キーでバネの動きの途中で一時停止し、<code>cubic-bezier(0.34, 1.56, 0.64, 1)</code> を自動抽出 &rarr; 構造化 Markdown / JSON を出力</em>
</p>

## 3 ステップのワークフロー

<p align="center">
  <img src="docs/workflow-3steps-ja.png" alt="3 ステップ導入フロー: 01 操作・スロー再生、02 Fキーで停止して注釈、03 構造化プロンプトを出力" width="100%" />
</p>

## テキスト指示との違い

| 従来のテキスト指示 | UI Fixer が出力する指示 |
| --- | --- |
| 「保存ボタンを見出しの右端に合わせて」 | 正確な座標 `[1180, 24, 132, 40] px`（`81.94%, 2.67%`）、`role=button / identifier=save-button`、意図タグ「位置・余白」と切り抜き PNG を添付。 |
| 「モーダルのバウンスが途中で跳ねすぎる」 | ライブ DOM セレクタ `[data-testid="deployment-modal"]` と `modalSpring 460ms cubic-bezier(0.34, 1.56, 0.64, 1)（25% で停止 · speed=0.25x · frozen）` を自動抽出。 |
| AI が推測で対象を探し、手戻りが発生する | 注釈位置・CSS 数値・注釈入り全体画像・範囲別クロップを 1 回で渡し、手戻りを減らします。 |

## 主な機能

<p align="center">
  <img src="docs/features-bento-ja.png" alt="UI Fixer の主要機能: フルページ表示とパネル折りたたみ（v0.2.1）、Space 長押し移動と非表示キープ（v0.2.2）、モーション確認とイージング取得、日英切替 0.0px シフトとモバイル対応" width="100%" />
</p>

- **フルページ表示（v0.2.1 の新機能）**: HTML と `--url` の画面は **フルページ** の高さで開きます。幅はプリセットのまま、iframe をページ全体の実測の高さ（上限 `16,384px`）まで広げるので、下のほうの要素もスナップでき、正確な座標で書き出せます。測る前に `vh` / `dvh` / `svh` / `lvh` / `vmin` / `vmax` をプリセットの画面サイズの px に置き換えるため、`100vh` のヒーローが iframe と一緒に伸び続けることはありません。縦長のページはステージの幅に合わせて表示し（Fit Width）、**固定** に切り替えるとプリセットどおりの高さでページ内をスクロールします。`--build-static` の単一 HTML でも同じように動き、実測したサイズは出力にも反映されます。**固定** を使うべきページは [ライブ HTML とモーション確認](#ライブ-html-とモーション確認) を参照してください。
- **パネルの折りたたみと Zen モード（v0.2.1 の新機能）**: デスクトップでは、`[` で画面一覧、`]` で注釈一覧、`\` で両方を畳み、ステージをウィンドウの幅いっぱいに使えます。畳んだ後もステージの端に小さなボタンが残り、画面数と注釈数を表示し、**出力** から 1 クリックで書き出せます。開閉の状態はブラウザに保存されます。
- **Space 長押しのグライド移動と非表示キープ（v0.2.2 の新機能）**: `Space` を押したままポインターを動かすと、クリックせずにキャンバスを滑らかに移動できます。Studio 上でも、ライブプレビューの中にフォーカスがあっても効き、動かし始めに画面が跳ねません。`O` かツールバーの目のボタンでキャンバス上の注釈を隠しても、注釈一覧・件数・書き出しには全件が残ります。非表示のまま注釈を追加・選択すると、その 1 件だけを表示し、もう一度切り替えるまで非表示を保ちます。
- **静止画 3 ツール（V スマート・P 要素・ピン・R 範囲選択〔Shift で 1:1〕）と要素自動選択**: 要素を自動選択するスマート選択（`V`）、要素・ピン（`P`）、範囲選択（`R`）を使い分けられます。`V` と `R` のどちらでも、ドラッグ中に `Shift` を押すと範囲を 1:1 の正方形に固定できます。意図タグと修正コメントを付けて、取り消し・やり直ししながら、Markdown / JSON・注釈入り PNG・注釈ごとのクロップを出力します。
- **UI・Web・スライド・PDF・文言を一つのスタジオで**: アプリのスクリーンショット、PNG / JPEG に書き出したスライドや PDF のページ、言い回しを直したい文言の画面を、同じ手順で指摘できます。どの注釈にも実ピクセルと % の座標、意図タグが付くため、AI はどこを何のために直すかを取り違えません。
- **HTML プロトタイプと `localhost` のライブプロキシ**: 静止画と同じ画面一覧でローカル HTML を開けるほか、開発サーバー（`--url http://localhost:3000`）を Studio とは別のプレビュー用オリジンでプロキシ表示します。Vite / Next.js の HMR 用 WebSocket も中継します。**操作 (`I`)** と **注釈 (`A`)** を切り替え、Desktop / Tablet / Mobile の表示幅や Route 欄で画面を確認し、ライブ DOM の CSS セレクタを自動取得します。
- **アニメーション途中のモーション確認**: ライブ HTML や `localhost` 画面の再生速度を `1x` から `0.1x` まで落とし、`F` キーで動きをその場で停止できます。停止した瞬間の要素をクリックすると、CSS トランジション／アニメーションの時間・`cubic-bezier(...)`・停止位置が自動でポップオーバーと出力データへ記録されます。
- **単一 HTML 書き出しとスマートフォン・タブレット対応**: `--build-static report.html` でサーバー不要の自己完結 HTML を生成でき、ローカルサーバーをネットワークに公開せず iOS / iPadOS / Android 実機で確認できます。縦画面・横画面のどちらにも追従し、2本指ピンチズームや Hand / Pan（`H`）で快適に操作できます。
- **番号付きのレビューラウンド**: 書き出すたびに `<out>/rounds/round-NNN/` へ保存し、最新版は `<out>` 直下にも置きます。注釈番号は振り直しません。`#2` を消しても `#1` と `#3` はそのままで、次の注釈は `#4` になります。再読み込みやラウンドをまたいでも同じです。
- **外部依存ゼロ・日英バイリンガル対応**: 純粋な ESM（`src/cli.mjs`）として **Node.js と Bun の両方**で動き、外部 npm 依存・テレメトリー・外部通信はありません。英語と日本語をレイアウト崩れなし（0.0px シフト）で切り替えられ（`--lang en` / `--lang ja`）、macOS の `Cmd` と Windows / Linux の `Ctrl` 表記も自動判定します。

## クイックスタート

UI Fixer は **Node.js `22.18.0` 以上**（`npx`）または **[Bun](https://bun.sh/) `1.1.0` 以上**（`bunx`）で動きます。外部 npm 依存のない単一の ESM の CLI なので、ビルドの手順はありません。

スクリーンショットのフォルダを指定して、GitHub からそのまま起動できます。

```sh
npx github:ximanuki/ui-fixer ./screenshots
bunx github:ximanuki/ui-fixer ./screenshots
```

プロジェクトに一度入れておけば、`npx ui-fixer` でローカルの実行ファイル（`node_modules/.bin/ui-fixer`）を起動できます。UI Fixer は npm レジストリには公開していないため、名前だけで入れず、GitHub か `npm pack` で作った tarball から入れてください。

```sh
npm install --save-dev github:ximanuki/ui-fixer
npx ui-fixer ./screenshots
```

リポジトリをクローンして、同梱の 3 画面サンプル（ダッシュボード画像・ライブ HTML・モーション試作画面）をすぐ試すこともできます。

```sh
git clone https://github.com/ximanuki/ui-fixer.git
cd ui-fixer
node src/cli.mjs ./examples/demo     # Bun の場合: bun src/cli.mjs ./examples/demo
```

HTML プロトタイプを直接開く、または起動中のローカル開発サーバーをプロキシする場合:

```sh
node src/cli.mjs ./prototype.html
node src/cli.mjs --url http://localhost:3000
```

起動時の言語指定、自動ブラウザ起動の抑止、保存先フォルダの変更、ポートの固定、サーバー不要の単一 HTML 出力:

```sh
node src/cli.mjs --dir ./screenshots --lang ja
node src/cli.mjs ./screenshots --lang en --out ./report --no-open
node src/cli.mjs --url http://localhost:5173 --port 4600 --preview-port 4601
node src/cli.mjs --dir ./screenshots --build-static report.html
```

- **macOS / Windows / Linux** に対応し、OS に合わせて `Cmd` / `Ctrl` 表記やトラックパッド・マウス操作を自動調整します。
- サーバーは **`127.0.0.1` のみ**で待ち受けます。Studio とプレビューはそれぞれ別のループバックのポートを使います（`--port` / `--preview-port` を指定しなければ空いているポートを自動で選びます）。対話型ターミナルではブラウザーを自動で開きます。
- `--build-static` で出力した HTML は `file://` でもローカル動作し、静的モードの作業データはブラウザー内に保存され、必要なタイミングでファイル出力できます。
- 古い Node.js で起動した場合は、スタックトレースではなく必要なバージョンを示すメッセージで終了します。

## ライブ HTML とモーション確認

ローカルの HTML ファイルは単体で開けるほか、画像と同じディレクトリに置けば画面一覧へまとめて表示できます。相対アセットは HTML ファイルのあるディレクトリ、または `--dir` で指定したディレクトリ内からのみ配信します。

Studio（ツールバー・注釈一覧・書き出し）とプレビューの iframe は、**別々のループバックのオリジン**で動きます。`--url http://localhost:3000` で開発サーバーを繋ぐと、プレビュー側のオリジンが開発サーバーを元のパスのままプロキシするため、絶対 URL、クライアント側のルーティング、HMR がそのまま動きます。

- **操作 (`I`)** でタブ切替やドロワー開閉を行い、**注釈 (`A`)** に切り替えてライブ DOM 要素や範囲へマークを付けます。
- **Desktop / Tablet / Mobile** のプリセット切替と **Route** 欄から、プロキシ内の各画面へ移動できます。
- **フルページ表示**: HTML と `--url` の画面は、最初から **フルページ** の高さで開きます。幅はプリセットのまま、iframe の高さをページ全体の実測値まで広げます（上限 `16,384px`）。そのため、下のほうにある要素もスナップでき、正確な `[x, y, w, h]` で書き出せます。測る前に、ページと同じオリジンのスタイルシートとインラインスタイルにある `vh` / `dvh` / `svh` / `lvh` / `vmin` / `vmax` を、プリセットの画面サイズから求めた px に置き換えます（`vh` などは高さ、`vmin` / `vmax` は短い辺 / 長い辺が基準）。たとえば `1440x900` では `100vh` が `900px` になるので、`100vh` のヒーローは iframe と一緒に伸びず、1 画面分の高さのままです。これ以外の方法で画面の高さを使うページは、置き換えの対象外です。スクリプトで `innerHeight` から高さを決めるページ、`html, body { height: 100% }` のように `height: 100%` をつないで高さを決めるページ、Shadow DOM や別オリジンのスタイルシートで高さを決めるページは、広げた iframe の中で伸びることがあります。その場合、後ろの内容が iframe の下にはみ出したり、高さが上限の `16,384px` に達したりします。こうしたページでは **固定** を使ってください。**固定** に切り替えると、プリセットどおりの高さ（例: `1440x900`）に戻り、ページ内でスクロールします。このとき `vh` などの値も元に戻ります。縦長のページ（高さが幅の `1.8` 倍超）は、ステージの幅に合わせて上端から表示します。自分でズームやパンをした後は、その表示を保ちます。
- ライブ画面の要素注釈には、画面上の座標に加えて DOM から取得した CSS セレクタが自動で含まれます。
- Vite や Next.js などの HMR 用 WebSocket は、パス・クエリ・サブプロトコルを保ったまま、ループバックの開発サーバーへ中継します。`Host` は開発サーバーのものに書き換えます。`Origin` を開発サーバーのオリジンに書き換えるのは、プレビューのオリジン（`http://127.0.0.1:<previewPort>` または `http://localhost:<previewPort>`）から来た場合だけです。ほかの `Origin` を持つハンドシェイクは `403`、`Origin` ヘッダーが重複しているものや不正なヘッダー（単独の CR・LF、NUL、行頭の空白による継続行）を含むものは `400` で拒否し、開発サーバーへは接続しません。
- アプリ内の `pushState` / `replaceState` / `popstate` による画面遷移は、Route 欄へ自動で反映されます。

### モーション確認の手順

1. ライブ HTML または `localhost` 画面で、**速度**を `1x` から `0.1x` の間で調整します。
2. 確認したいフレームで **`F`** キーを押す（または **停止 / 再開** をクリック）と、進行中および新規の CSS トランジション・アニメーションを一時停止し、自動で**注釈モード**へ切り替わります。
3. 止まった要素を選ぶと、カーブ（`cubic-bezier(...)` など）・時間・停止率・再生速度が意図タグ「**動き・モーション**」とともにポップオーバー、注釈カード、Markdown / JSON 出力へ自動記録されます。もう一度 **`F`** を押すと**操作モード**へ戻ります。

同梱の単体サンプルは [`examples/demo/02_motion_prototype.html`](examples/demo/02_motion_prototype.html) でそのまま試せます。

ホバー時の要素選択、クリックでの要素選択、モーションの操作、Route の同期は、すべて送信先オリジンを固定した `postMessage` で行います。相手はプレビュー側が各ページへ差し込む小さなブリッジスクリプト（`/__ui-fixer-bridge__.js`）です。Studio はフレーム内の DOM を直接触らず、プロトタイプ側のスクリプトも Studio へは届きません（[セキュリティとプライバシー](#セキュリティとプライバシー)を参照）。

## 出力プロンプト例

```md
【UI Fixer 修正指示】
対象: Product Dashboard & Motion Prototype
作成: 2026-12-04T10:00:00.000Z
ラウンド: 1
注釈: 2 件 / 画面 2 枚
座標: 画像の左上を原点とする実ピクセル [x, y, w, h] と、画像サイズに対する % [x, y, w, h]

## 01_dashboard.png (1440 × 900 px)

### #1 要素 — button「Save changes」
- 座標: [1180, 24, 132, 40] px / [81.94%, 2.67%, 9.17%, 4.44%]
- 要素: role=button / label=Save changes / identifier=save-button
- 意図: 位置・余白
- コメント:
  > ボタンをページタイトルの右端に合わせてください。

## 02_motion_prototype.html (live DOM · 1440 × 900 px)

### #2 要素 — [data-testid="deployment-modal"]
- 座標: [420, 210, 520, 320] px / [29.17%, 23.33%, 36.11%, 35.56%]
- セレクタ: [data-testid="deployment-modal"]
- 意図: 動き・モーション
- モーション: modalSpring 460ms cubic-bezier(0.34, 1.56, 0.64, 1) · 25% · 0.25x · frozen
- コメント:
  > スプリングの跳ね返りを抑えて cubic-bezier(0.22, 1, 0.36, 1)・280ms へ調整してください。
```

## 要素の自動選択

スクリーンショットと同じ場所に `.elements.json` を置くと、UI Fixer が要素の範囲を自動選択し、アクセシビリティ情報や識別子を指示書へ自動で含めます。[Playwright 用ヘルパー](adapters/playwright-elements.mjs)を使えば、撮影と同時に要素データを書き出せます。

```js
import { captureWithElements } from "./adapters/playwright-elements.mjs";

await captureWithElements(page, "dashboard.png", { fullPage: true });
```

Web、macOS、iOS、Flutter、Figma から `.elements.json` を出力する仕様は [スキーマと作成ガイド](adapters/ELEMENTS_SCHEMA.md) にまとめています。

## スマートフォン・タブレット対応

iOS、iPadOS、Android のスマートフォンおよびタブレットで、**縦画面・横画面のどちらにも対応**しています。端末の回転に合わせてキャンバスを自動フィットし、高さの狭い横画面でも操作欄が収まるようレイアウトを調整します。

- **スマートフォン**: コンパクトな上部バー、画面下部の固定ツールドック、下から引き上げる画面一覧・注釈一覧シートを採用しています。
- **タブレット**: キャンバスを広く取り、左右から開くドロワー（横向き大画面では 3 ペイン）で画面一覧と注釈一覧を表示します。
- **タッチ操作と静的配信**: 2本指ピンチズームやパン、Hand / Pan（`H`）での1本指移動に対応し、`--build-static` で書き出した単一 HTML を実機でそのまま確認できます。

デスクトップ（幅 `1025px` 以上）では、画面一覧と注釈一覧のパネルを畳んで、ステージをウィンドウの幅いっぱいに使えます。パネル上部のボタンか、`[`（画面一覧）、`]`（注釈一覧）、`\`（両方）で切り替えます。畳んだパネルの代わりに、ステージの端に小さなボタンが残ります。画面数と注釈数を表示し、**出力** から 1 クリックで書き出せます。開閉の状態はブラウザに保存されます。入力欄やプレビュー内で文字を入力しているときと、ポップオーバーやダイアログを開いているときは、これらのキーで開閉しません。タブレットとスマートフォンでは、`[` と `]` で従来のドロワーを開きます。

## トラックパッドとキーボード

トラックパッドの2本指スクロールやピンチズーム、`V` / `P` / `R` / `H` によるツール切替、`Space` 長押しでのパン、`O` でのキャンバス上の修正指示の非表示、`F` でのモーション停止・再開、`Cmd/Ctrl+Enter` での即時保存に対応しています。

<details>
<summary>すべてのトラックパッド・キーボードショートカットを見る</summary>

| 操作 | ショートカット |
| --- | --- |
| トラックパッド／ホイールでパン | 2本指スワイプまたはスクロール（`Shift+スクロール` で横移動） |
| ズーム | ピンチ、`Cmd+スクロール`（macOS）、または `Ctrl+スクロール`（Windows / Linux） |
| スマート選択 | `V` |
| 要素・ピンツール | `P` |
| 範囲選択ツール | `R` |
| Hand / Pan ツール | `H` |
| ライブモーションの一時停止・再開 | `F` |
| 1:1 正方形に固定 | ドラッグ中に `Shift` |
| マウス・トラックパッドでパン | `Space` を押したまま、クリックせずにポインターを動かす（ドラッグでも可）。ライブプレビュー内にフォーカスがあっても使えます。中央ボタンのドラッグにも対応 |
| キャンバス上の修正指示（注釈）を隠す・表示する | `O` またはツールバーの目のボタン。注釈一覧・件数・書き出しには全件が残り、非表示のまま新規追加やカード選択をしてもその1件だけ一時表示されて非表示モードを維持します（再び `O` または目のボタンで全表示に戻ります） |
| 注釈を保存 | `Cmd+Enter` または `Ctrl+Enter` |
| 取り消し・やり直し | `Cmd+Z` / `Cmd+Shift+Z` または `Ctrl+Z` / `Ctrl+Y` |
| 画像を貼り付け | `Cmd+V` または `Ctrl+V` |
| 画面にフィット・等倍 | `0` / `1` |
| 画面一覧パネルの開閉（デスクトップ） | `[` |
| 注釈一覧パネルの開閉（デスクトップ） | `]` |
| 両方のパネルの開閉（デスクトップ） | `\` |

</details>

## セキュリティとプライバシー

完全にローカル環境での利用を前提としており、`127.0.0.1` のみでの待ち受け、確認するページを別オリジンに分ける構成、起動ごとの CSRF トークン検証、ループバック限定プロキシ、シンボリックリンクを含むパス境界チェックを備えています。

```text
 ブラウザーのタブ: Studio  http://127.0.0.1:<port>          （トークン・書き出し API・注釈）
   CSP frame-src <プレビュー>; frame-ancestors 'none'; Host・Origin・Sec-Fetch-Site を検証
   |
   |  postMessage のみ（双方で送信先オリジンを固定。contentDocument は使わない）
   v
 iframe: プレビュー        http://127.0.0.1:<preview-port>  （ローカル HTML・プロキシ・ブリッジ）
   sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
   |
   |  HTTP プロキシと WebSocket（HMR）中継。ループバック限定
   v
 開発サーバー              http://localhost:3000
```

<details>
<summary>セキュリティとプライバシーの詳細仕様を見る</summary>

- Studio とプレビューのサーバーは、どちらも `127.0.0.1` のみで待ち受けます。両者はポートが異なる**別オリジン**のため、確認中のページや開発サーバーのスクリプトは、Studio の DOM、`window.__UI_FIXER__`、CSRF トークン、Studio の応答のいずれも読めません。
- Studio は自分の `Host` 宛ての要求にだけ応答します（DNS リバインディング対策）。別オリジンからのサブリソース読み込みは `Sec-Fetch-Site` で拒否し、すべての応答に `Cross-Origin-Resource-Policy: same-origin` を付けます。CSP では埋め込めるフレームをプレビューのオリジンに限り（`frame-src`）、Studio 自体は埋め込ませません（`frame-ancestors 'none'`）。
- 起動ごとにランダムな CSRF トークンを生成します。状態を変える Studio への `POST` は、`X-UI-Fixer-Token` ヘッダーでこのトークンを送らないと `403` で拒否します。要求に `Origin` や `Sec-Fetch-Site` ヘッダーが付いている場合は、Studio 以外の `Origin` と `same-origin` 以外の `Sec-Fetch-Site` も `403` で拒否します。これらのヘッダーが無い要求（ブラウザ以外のクライアント）は、トークンだけで検証します。トークンは起動直後に `window.__UI_FIXER__` から削除し、プレビューのオリジンへは一切渡しません。転送リクエストからも `X-UI-Fixer-Token` を取り除きます。
- プレビューのオリジンが返すのは、ローカル HTML、ループバックへのプロキシ、ブリッジスクリプトだけです。開発サーバーの `X-Frame-Options` と `frame-ancestors` は、Studio からだけ埋め込める設定に置き換え、ブリッジはページ自身の CSP に合わせて（nonce も考慮して）差し込みます。
- Studio とブリッジは、送信先オリジンを固定した `postMessage` だけでやり取りし、双方で `event.source` と `event.origin` を確認します。ライブ画面の iframe は `sandbox="allow-scripts allow-same-origin allow-forms allow-popups"`、`--build-static` の srcdoc は `sandbox="allow-scripts"` のみです。
- ライブ開発サーバーのプロキシ先は `localhost` / `127.0.0.1` / `::1` に限定し、ループバック外へのリダイレクトを拒否します。WebSocket の中継先も、指定したループバックの開発サーバーに限ります。
- ファイル操作ではパストラバーサルや外部へ抜けるシンボリックリンクを拒否し、書き込み先ではリンク先が存在しないシンボリックリンク（dangling symlink）も拒否します。
- 画像アップロードの上限は 20 MB、リクエスト本文の上限は 256 MiB です（超えると HTTP 413）。ラウンドの保存先もパス境界を確認し、`--out` の外を指す `rounds` のシンボリックリンクは拒否します。
- 外部 npm 依存、テレメトリー、外部ネットワークへの通信はありません。プロキシ機能も明示的に指定されたループバック先のみへ接続します。

</details>

## ライセンス

MIT。詳細は [LICENSE](LICENSE) を参照してください。
