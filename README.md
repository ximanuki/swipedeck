<a href="https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-banner-dark.png">
    <img src="assets/hero-banner-light.png" width="100%" alt="SwipeDuck｜複数のAIからの質問を、ひとつの窓口に。On Airのデモを開く">
  </picture>
</a>

# SwipeDuck

**[ブラウザで試す](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1)　·　[ローカルで起動](#ローカルデモ)　·　[エージェントを接続](#接続する)　·　[開発者向け資料](docs/REFERENCE.md)　·　[English](#english)**

Claude Code、Codex、Cursor など**普段お使いの AI エージェントだけでそのまま動きます**（外部のオーケストレータは不要です）。ローカルのマルチエージェント管理ツールである Orca を使っている環境では、Orca の判断待ちキューも自動で統合されます。

スマホでは、選択肢の矢印に合わせてカードを上下左右にスワイプ。**4択でも1回のスワイプ**で回答できます。PC のブラウザでは、質問の一覧と原文を並べてキーボードで操作できます。

## 主な機能

- **Claude Code 実行許可フック（`swipedeck hook claude`）**　既存の Bash / Write / Edit の実行許可プロンプトをそのままスマホへ届けます。`rm -rf` や `git push --force`、`.env` 書き込みなどの危険操作は赤い 0.65 秒長押しガードへ自動で切り替わり、トークンや鍵などの秘密情報は `<REDACTED>` に伏せ字化されます（`bun src/cli.ts hook snippet claude` で設定 JSON を即出力）。
- **汎用 MCP / HTTP Inbox（全 27 ツール対応）**　stdio MCP（`swipedeck mcp`）・Streamable HTTP（`POST /mcp`）・HTTP Inbox（`/api/inbox/asks`）で Claude Code・Codex・Cursor・Gemini CLI・OpenCode・Zed など幅広いエージェントから質問を受け取れます。Codex 向けに[返事の回収ガイド](docs/CODEX.md)と専用会話再開（`bun run codex:desk`）も用意しています。
- **両方向ファイル添付 ＆ 高速チャット**　下部ドックの「チャット」からエージェントへ直接話しかけられ、新着返信は未読アイコン点滅で知らせます。オーナー送信・エージェント返信の**両方向で画像・PDF・テキスト添付**に対応し、メモリキャッシュによる即時再表示と楽観送信で待ち時間を抑えています。
- **リッチなメディア確認**　画像・動画・音声・PDF をカードから開き、本物のフルスクリーン表示、**動画の 90° 回転**、上下ツールバーのタップ切替、複数画像の Before/After スライダー比較まで手元で完結します。
- **15 デザイン（14 テーマ＋Standard）・65 配色 ＆ Android ソース収録**　配色・背景写真・書体・ロゴ・動き・操作音をテーマごとにカスタマイズできます。また、ネイティブ音声入力付きの Android WebView ラッパーのソースを `android/` に収録しています（現時点ではソースビルド用で、公式署名済み APK の配布は行っていません）。

## デモを試す

[公開デモ（On Air 操作ガイド・10 枚のシナリオ）を開く](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1)と、最初にこんな質問が届きます。

> スマホ版の見出しを2案作りました。どちらをPC版にも反映しますか？

1. **画像を頼む**　「分からん」→「画面を見せて」→「画像を頼んで次へ」と進みます。
2. **見比べる**　「今すぐ送る」を押すと、2枚のプレビューが届きます。画像を開き、「比較」で境目を左右に動かします。
3. **返事をする**　カードに戻り、A案なら右、B案なら左へスワイプ。修正を頼むときは「コメント」に書けます。

| こんなとき | 実際のデモで試せること |
| --- | --- |
| [夜間の自動修正で、3件のうち2件だけがテストを通過](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&tour=0&take=batch) | 2件を下書きPRにするなら右へ。依存ライブラリの更新を先に調べるなら左へ。 |
| [告知画像を会場とSNSの両方で使いたい](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&tour=0&take=multi) | 横長と縦長を複数選択し、「縦長だけ、文字を大きく」とメモを添えます。 |
| [再試行の設定に出てきた用語を確認したい](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&tour=0&take=diff) | 「分からん」から「Decorrelated Jitter」を選んで聞き返すと、返ってきた説明を「辞書」で読み返せます。 |
| [データの削除を慎重に進めたい](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&names=agents&take=hold&tour=1) | 長押しの途中で指を離して中断できます。通常の回答は送信待ちの8秒間に取り消せます。 |

公開デモの質問と返事はサンプル（10 枚のガイド用シナリオ）です。回答やメモは外部のエージェントに送信されず、回答履歴と辞書はページの再読み込みでリセットされます。ローカルで `bun run demo` を起動した場合は、開発・動作確認向けの 8 枚のサンプルカードが表示されます。

### 返事と追加の依頼を使い分ける

- **コメント**　「今回は依存更新を保留して、型エラーだけ直して」と、その質問に回答します。画像・PDF・テキストの添付にも対応しています。
- **チャット**　下部ドックの「チャット」やエージェントの顔・名前から「先に差分を見せて」と頼めます。元の質問は判断待ちのまま残り、新着返信はアイコンの点滅で分かります。自由送信は Orca Bot と、受信用チャンネルを登録した HTTP Inbox に対応しています。[接続ごとの動作と添付・キャッシュ仕様](docs/AGENT-MESSAGES.md)
- **原文と添付**　依頼の全文やコードの差分を確認できます。画像、動画、音声、PDF もカードから開け、フルスクリーン表示・動画 90° 回転・画像比較に対応します。

## 操作とテーマ

![On Air、Mist、Daily、Halo、8-Bitのスマホ画面。見出しの比較、テスト結果、複数選択、コードの差分、長押し確認](assets/theme-gallery.png)

左上のシンボルか「設定」の「テーマ」から、14テーマと Standard の全 15 デザインを切り替えられます。14テーマには基本色を含む65通りの配色があります。Standard は6配色と Custom（4 色エディタ）に対応し、それぞれの明暗を選べます。

「設定」の「調整」で、色、背景写真、書体、ロゴ、動き、音色をテーマごとに保存できます。背景写真は選んだブラウザ内に保存されます。

| 目的 | スマホ | PC |
| --- | --- | --- |
| カードを探す | 右上の一覧アイコン | `/` で検索、上下キーで移動、`Enter` で表示 |
| 次・前のカードを読む | 確定ボタンのそばのページ切り替え | `J` と `K` |
| 原文を読む | 「原文」 | `I` キーまたは右上の書類アイコンで開閉（幅1,200px以上で左右表示。`Terminal` は最初から開きます） |
| 複数選択を切り替える | 「複数選択」をタップ | `M` で切り替え、数字キーで項目を選択 |
| 取り消す | 送信待ちの帯で「取り消す」 | `U` で直前の回答を取り消す |
| 操作を確認する | 設定の「操作ガイド」 | `?` |

[全配色と操作の詳細](docs/THEMES.md)　[操作音の設計](docs/SOUND.md)　[データと権限](SECURITY.md)

## ローカルデモ

インストールせずに試す場合は、[公開デモ（10 枚のガイド付きデモ）](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1)だけで始められます。以下は自分の PC でローカルの開発サンプル（8 枚の合成カード）を起動する手順です。

[Bun](https://bun.sh/)（`>= 1.2`）と Git を用意します。PDF ページプレビューや単体テスト（`bun test`）までまとめて使う場合は Poppler（macOS: `brew install poppler` / Debian・Ubuntu: `sudo apt-get install -y poppler-utils`）も導入してください。

```sh
git clone https://github.com/ximanuki/swipedeck.git
cd swipedeck
bun install --frozen-lockfile
bun run demo
```

起動した PC で、ターミナルに表示された URL（既定 `http://127.0.0.1:4178/?theme=onair`）を開きます。ポートが使用中なら `bun run demo --port 0` で起動し直してください。ローカルデモは自分のエージェントやローカルのアバター設定には一切接続しません。

1. **左右の動きを試す**　設定から「操作ガイド」を開きます。中央のカードを左右に動かしてみてください。
2. **原文から選ぶ**　ガイドを閉じ、カードの「原文」を押します。原文の選択肢を押すとカードに反映されます。確定するまでは選び直せます。
3. **取り消す**　回答を確定すると、8秒のカウントダウンが始まります。「取り消す」でカードに戻ります。続けて答えたときは、送信待ちの帯を押して対象を選べます。

デモを終了するにはターミナルで `Ctrl+C` を押します。

## 接続する

ローカルデモを終了し、同じディレクトリで自分の受信箱を起動します。最初に `start` を一度起動すると `~/.swipedeck/` と認証トークン（`inbox-token`, `0600`）が自動作成されるため、その後で別ターミナルから `doctor` を実行すると状態診断と MCP 設定スニペットをそのまま確認できます（初回 `start` 前に `doctor` を実行しても正常ですが、データディレクトリやトークン未作成・サーバー未起動の想定 `warn` が表示されます）。

```sh
bun run build
bun src/cli.ts start
```

起動した PC で `http://127.0.0.1:4177/` を開くと、自分の受信箱が表示されます。別ターミナルで次を実行すると、接続確認とクライアント設定例が出力されます。

```sh
# 状態確認 & Claude Code / Codex / Cursor 向け MCP 設定を表示
bun src/cli.ts doctor

# Claude Code の実行許可フック設定（~/.claude/settings.json 用）を出力
bun src/cli.ts hook snippet claude
```

初期設定では汎用受信箱（HTTP Inbox）と MCP（stdio / Streamable HTTP `/mcp`）が有効です。Orca CLI がある環境では Orca の判断待ちも自動で表示されます（Orca が無くてもそのまま使えます）。

- **最初の1枚**　質問が届く前は「練習カードを開く」で受信から回答履歴まで試せます。練習結果は自分の受信箱に残ります。
- **エージェントとの接続**　[接続ガイド（全 27 ツール）](docs/INTEGRATIONS.md) から使うツールを選びます。カードの内容は [質問の書き方](docs/ASKING.md) を参照してください。
- **Codex で返事を受け取る**　通常の会話は回答の保存だけでは再開しません。[待ち方と作業再開時の確認手順（docs/CODEX.md）](docs/CODEX.md)に、作業先の `AGENTS.md` に貼れる例があります。
- **iPhone・iPad**　[ホーム画面に追加する手順と新着通知の設定](docs/IPHONE.md)。Safariから接続し、アプリを閉じている間の通知も必要に応じて設定できます（通知は実験的機能（実機確認前）です）。
- **スマホ**　PC でサーバーを起動し、[スマホ用の接続先（Tailscale Serve 等・所有者端末限定）](docs/REFERENCE.md#orca-integration-and-https-for-mobile-pwa) を設定してから「設定」の「スマホを QR でつなぐ」を開きます。[Android アプリ（ソースビルド用）](docs/REFERENCE.md#standalone-android-app-android) も利用できます。

> [!IMPORTANT]
> 実際の受信箱では、スワイプで指を離すことや矢印キーを押すことも回答操作になります。戻せない選択肢には 0.65 秒の長押しが必要です。確定後に「今すぐ送る」を押したときやタブを閉じたときは、残り時間を待たずに送信を試みます。送信後は取り消せません。

## 辞書の同期と「分からん」の記録

外部の辞書との同期や、聞き返しの記録は任意です。LLM-Wiki などとの連携には別途設定が必要です。

<details>
<summary>同期プログラム、環境変数、受信箱APIの設定を見る</summary>

すべて初期設定ではオフです。必要な機能だけ、サーバーの環境変数またはデータディレクトリの `config.env` に設定して再起動します。デモでは辞書の同期も記録の保存も行いません。

| 環境変数 | 設定と動作 |
| --- | --- |
| `SWIPEDECK_LEXICON_SYNC_BIN` | 信頼できる同期プログラムの絶対パス。例は `/usr/local/bin/llm-wiki`。未設定・空欄なら実行しません。 |
| `SWIPEDECK_LEXICON_SYNC_ARGS` | 引数のJSON文字列配列。既定は `[]`。例は `["lexicon","sync","--local","{{LEXICON_PATH}}","--json"]`。要素全体が `{{LEXICON_PATH}}` のときだけ辞書のパスに置き換えます。 |
| `SWIPEDECK_LEXICON_SYNC_DEBOUNCE_MS` | 最後の変更から実行までの待ち時間。既定は1,500ミリ秒、範囲は0〜60,000。 |
| `SWIPEDECK_LEXICON_SYNC_TIMEOUT_MS` | 実行の制限時間。既定は30,000ミリ秒、範囲は1,000〜120,000。 |
| `SWIPEDECK_CLARIFY_CAPTURE_ENABLED` | `1` または `true` で、送信に成功した「分からん」をデータディレクトリの `clarify-events.jsonl` に保存します。 |
| `SWIPEDECK_CLARIFY_CAPTURE_PATH` | 専用の保存先ファイル。パスの指定だけでも保存が有効になります。 |
| `SWIPEDECK_WIKI_WAKARAN_HINT` | `1` または `true` で、Orcaの引き継ぎとMCPの `get_answer` に解決後の記録手順を添えます。用語だけの場合はメモがあるときに限ります。 |
| `SWIPEDECK_WIKI_CLI_NAME` | 手順に表示するコマンド名。英数字と `.`、`_`、`-` が使えます。既定は `llm-wiki`。 |

辞書の変更を保存すると、応答を待たせずに同期を予約します。シェルは使いません。同期プログラムにはサーバーの環境変数から `SWIPEDECK_INBOX_TOKEN`、`SWIPEDECK_SESSION_SECRET`、`SWIPEDECK_AUTH_TOKEN` で始まる変数を除き、`SWIPEDECK_LEXICON_PATH` と変更理由の `SWIPEDECK_SYNC_REASON` を設定して渡します。実行中の変更は次の1回にまとめます。終了コード2かJSON出力の空でない `conflicts` 配列は競合を示します。競合やエラーの後は次の変更まで再実行しません。

記録には質問の抜粋・メモ・用語が含まれます。一般的な認証情報をマスクし、所有者のみ読み書きできるファイル（`0600`）に最大500件・512 KiBまで保存します。上限に達すると処理済みの古い記録から削除します。マスクには限界があるため、共有前に内容を確認してください。Wikiへの転記は手動です。解決後、文脈・失敗・判断・実測のいずれかに当てはまる場合だけ、秘密情報を含まない原文を引用します。

### 受信箱API

以下はすべて受信箱の `Authorization: Bearer <token>` が必要です。

- `GET /api/inbox/lexicon/sync-status` で同期の有効状態、実行中・再実行待ち、最終結果、エラーや競合の件数を確認できます。
- 用語辞書は `GET /api/inbox/lexicon` で読み、オーナーが依頼した新規語1件は説明付きで `POST /api/inbox/lexicon`（MCP `add_lexicon_word`）から追加できます。既存語は変更せず、pending の説明補完には `PATCH /api/inbox/lexicon` を使います。
- `GET /api/inbox/clarify-events?status=open&reason=context&limit=50` は `enabled`、新しい順の `events`、絞り込み後の総数 `total` を返します。条件はすべて任意です。`reason` は `term`、`visual`、`dense`、`access`、`consequence`、`verify`、`discuss`、`remix`、`reframe` と、古い画面から届く `context` で、選ばれた理由（`reasons`）のどれかに当たれば返します。件数は既定50件、範囲は1〜200件です。エージェントごとの個別トークンでは自分宛ての記録だけが対象です。
- `PATCH /api/inbox/clarify-events/:id` に `{"status":"promoted","promotedRecordPath":"records/example.md"}` のようなJSONを送ると、転記先を記録できます。`status` は `open`、`promoted`、`dismissed`。転記先は任意です。半角英数字と `.`、`_`、`-`、`/` のみで構成した相対パスを指定します。`..`、空の区間、単独の `.` は使えません。個別トークンでほかのエージェントの記録を指定すると `404` になります。

</details>

## English

SwipeDuck brings approval prompts and questions from **Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Zed, and any MCP / HTTP AI agent** into one mobile-first inbox — **no external orchestrator required** (if you also use Orca, a local multi-agent workspace tool, its queues integrate automatically).

Swipe in one of four directions on your phone, or review the original request side-by-side on desktop (`Terminal` opens the original pane automatically; other themes toggle it with `I` or the top-right document icon at `≥ 1,200 px`). Highlights include the **Claude Code approval hook (`swipedeck hook claude`)** with automatic red hold-to-confirm guards on dangerous commands and `<REDACTED>` secret masking, bidirectional image/PDF/text attachments, instant cached chat & optimistic send, native fullscreen + 90° video rotation + Before/After image compare, 15 designs (14 themes + Standard) with 65 palettes, and a source-buildable Android wrapper under `android/` (no prebuilt signed APK is distributed yet).

[iPhone setup and optional Web Push](docs/REFERENCE.md#iphone-home-screen-notifications) (notifications are experimental: not yet verified on a physical iPhone / 実験的機能（実機確認前）)

### Try the Hosted Demo

[Try the guided demo (10-card On Air walkthrough)](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1) · [Review changes before a pull request](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&take=batch&names=agents&tour=0) · [Explore the glossary](https://swipedeck-demo.ximanuki-qota.workers.dev/?theme=onair&take=diff&names=agents&tour=0)

> **Note:** The hosted demo uses sample data (nothing is sent to a live agent). Its sample card copy is primarily in Japanese, while the app UI itself can be switched live between **Japanese and English** in Settings. Running `bun run demo` locally serves an isolated 8-card developer sample deck instead.

### Quickstart (Local Inbox & Claude Code Hook)

Requires [Bun](https://bun.sh/) (`>= 1.2`) and Git. For PDF page previews and running the full unit test suite (`bun test`), also install Poppler (`brew install poppler` on macOS, `sudo apt-get install -y poppler-utils` on Debian/Ubuntu).

```sh
git clone https://github.com/ximanuki/swipedeck.git
cd swipedeck
bun install --frozen-lockfile
bun run build
bun src/cli.ts start
```

Open `http://127.0.0.1:4177/` on that computer. Then connect your agent from a second terminal:

```sh
# 1. Print Claude Code approval-hook JSON for ~/.claude/settings.json (no raw token embedded)
bun src/cli.ts hook snippet claude

# 2. Or register SwipeDuck as a local stdio MCP server (reads ~/.swipedeck/inbox-token automatically)
claude mcp add swipedeck -e SWIPEDECK_AGENT_NAME="Claude Code" -- bun "$(pwd)/src/cli.ts" mcp

# 3. Inspect setup & print Codex / Cursor MCP snippets
bun src/cli.ts doctor
```

Swipes and arrow keys can submit a choice. Irreversible choices require a 650 ms hold. Undo is available for 8 seconds unless you press Send now or leave the page. Press `J` / `K` to browse cards, `I` to toggle the original text, `U` to undo, and `?` for keyboard shortcuts.

[CLI and API reference](docs/REFERENCE.md) · [Integrations](docs/INTEGRATIONS.md) · [Codex follow-up (JA)](docs/CODEX.md) · [Security](SECURITY.md) · [Release checks](docs/RELEASE.md)

## License

Code and documentation: [MIT License](LICENSE) © 2026 ximanuki.

Bundled third-party assets have separate terms and are **excluded** from the MIT grant (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)):
- Self-hosted fonts (`public/brand/*.woff2`): **SIL OFL 1.1 only** ([public/brand/LICENSES.txt](public/brand/LICENSES.txt))
- Third-party product names & brand marks (`src/server/agent-icons.ts`): nominative identification only ([Third-party trademarks](docs/REFERENCE.md#third-party-trademarks))
- Audio banks (`public/sfx/`, `public/foley/`, `public/voice/`): provenance and licensing in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
