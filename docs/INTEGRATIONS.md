# AI エージェントとつなぐ（MCP ＆ HTTP Inbox）

**Codex で質問を送る方へ**: [返事の待ち方と再開時の確認手順（docs/CODEX.md）](CODEX.md) を参照してください。通常の会話を閉じたあとは、同じ `askId` で回答を取りに行く必要があります。

質問への回答と別にメッセージを受け取るには、[エージェントへのメッセージ](AGENT-MESSAGES.md)の Inbox 接続を参照してください。

SwipeDuck は Orca の Bot に加えて、MCP（stdio または Streamable HTTP）か HTTP を話せるエージェントなら何からでも判断カードを受け取れます。この文書は、接続方式・CLI・設定例・API リファレンス・動作確認をまとめたものです。

- **MCP（stdio）**：`bun src/cli.ts mcp`（`"bin"` 経由の `swipeduck mcp`、従来の `bun run mcp` も同じ）が stdio の MCP サーバーです。ツールは `ask_owner`・`get_answer`・`list_asks`・`cancel_ask`・`get_lexicon`・`fill_lexicon_note`・`add_lexicon_word`・`react_chat` の 8 つ、リソースは `swipeduck://lexicon`（Markdown）です。
- **MCP（Streamable HTTP）**：起動中の SwipeDuck の `POST /mcp` に `Authorization: Bearer <inbox-token>` を付けて直接つなぎます（別プロセス不要）。
- **HTTP Inbox**：MCP を使わない環境（CI・Webhook・シェル）は `POST /api/inbox/asks` に直接送ります。

設定の確認と各クライアント向けの設定例（トークンは伏せ字）は `bun src/cli.ts doctor`（`swipeduck doctor`）が表示します。トークンファイルの状態は `bun src/cli.ts token` で確かめられます（値そのものは `--print` を付けたときだけ出力）。

下の例の `/path/to/swipeduck` は、このリポジトリを置いた場所の絶対パスに置き換えてください。

---

## 0. SwipeDuck の起動・CLI・`config.env`

```bash
cd /path/to/swipeduck
bun install --frozen-lockfile
bun run build
bun src/cli.ts start                  # http://127.0.0.1:4177（Orca が無いマシンでも Inbox + /mcp だけで動く）
bun src/cli.ts doctor                 # 環境診断 & MCP スニペット出力（トークン本体は出さない）
bun src/cli.ts token                  # ~/.swipeduck/inbox-token の権限・文字数チェック（--print で出力）
bun src/cli.ts qr                     # 接続先オリジン URL のみの端末 QR を表示（資格情報は含めない）
bun src/cli.ts service install        # macOS LaunchAgent 常駐登録（--dry-run で事前確認）
bun src/cli.ts hook snippet claude    # Claude Code 実行許可フック用の設定 JSON を出力
```

初回の起動で `~/.swipeduck/`（`0700`）配下に `~/.swipeduck/inbox-token`（`0600`、256-bit）が自動生成されます。stdio MCP サーバーは同じユーザーのこのファイルを自動で読むため、クライアント設定にトークンを書く必要はありません。別ユーザーや別マシンから接続するときだけ `SWIPEDUCK_INBOX_TOKEN` または `SWIPEDUCK_INBOX_TOKEN_FILE` を渡します。

既存の `~/.swipedeck/` だけがある場合、以下の保存先はすべてそのまま旧フォルダを使います。MCP は一度だけ登録してください。辞書は `swipedeck://lexicon` でも読めます。

### `~/.swipeduck/config.env`（任意）

シェル設定を汚さずに既定値を永続化したい場合、`~/.swipeduck/config.env`（または `SWIPEDUCK_CONFIG_ENV` で指定した絶対パス）に `KEY=VALUE` 形式で書けます。

```dotenv
# コメント可。export 接頭辞も解釈される
SWIPEDUCK_PORT=4177
SWIPEDUCK_ALLOWED_HOSTS="deck.example.com"
SWIPEDUCK_PUBLIC_URL="https://my-mac.tail-example.ts.net:7443"
SWIPEDUCK_AGENT_NAME="Claude Code"
```

- 適用されるのは **`SWIPEDUCK_*` と `SWIPEDECK_*` キーのみ** です（`PATH` 等は変更されません）。
- シェルの環境変数にすでに設定されているキーは常にそちらが優先されます。
- 通常ファイル（非シンボリックリンク、最大 64 KiB、認証情報ディレクトリ外）のみ読み込み、値はログや `doctor` に出力されません。
- 用語辞書の既定パスは `~/.swipeduck/lexicon.md` です。既存の `~/.agents/owner-lexicon/LEXICON.md` がある場合は（`SWIPEDUCK_LEXICON_PATH` 未指定時）自動でそちらを使い続けます。

MCP サーバー（stdio）が読む環境変数：

| 変数 | 既定 | 意味 |
|---|---|---|
| `SWIPEDUCK_URL` | `http://127.0.0.1:4177` | SwipeDuck の URL（`http:`／`https:` のみ、`user:pass@` 不可） |
| `SWIPEDUCK_INBOX_TOKEN` | なし | トークン本体（32 文字以上、空白・制御文字不可） |
| `SWIPEDUCK_INBOX_TOKEN_FILE` | `~/.swipeduck/inbox-token` | トークンファイル（`SWIPEDUCK_DATA_DIR` に追従） |
| `SWIPEDUCK_AGENT_NAME` | `Agent` | カードに出す名前（`ask_owner` の `agent` を省いたとき） |
| `SWIPEDUCK_MCP_MAX_WAIT_SECONDS` | `45` | 1 回の MCP RPC 待機上限（`5..120` 秒に丸め。既定 `45` 秒は 60 秒／120 秒／180 秒のあらゆる MCP クライアントで安全） |

### 長く待つときの注意（60 秒／120 秒／180 秒 全 MCP クライアント共通タイムアウト耐性）

Zed（60 秒）・Claude Code HTTP `/mcp`（60 秒）・Cursor／Grok Build／OpenCode／Cline／`@modelcontextprotocol/sdk`（60 秒）・Codex（60〜120 秒）・Antigravity（180 秒）など、あらゆる MCP クライアントで `askId` や回答を取りこぼさないよう、SwipeDuck は **カードの有効期限（`timeoutSeconds` / `expiresAt`、既定 300 秒・最長 3600 秒）** と **1 回の RPC 待機上限（既定 45 秒、`SWIPEDUCK_MCP_MAX_WAIT_SECONDS` で 5〜120 秒に変更可）** を分離しています。

- **比べる欄**：`options[]` に `change`（誰の何がどう変わるか）/ `pros` / `cons` / `effort` を書くと、カードに比較表で出ます。画像のない前後の比較は `before` / `after`。すべて任意です（[ASKING.md §3.4](ASKING.md#34-比べる欄カードに比較表で出る)）。
- **問いの自動チェック**：見た目を選ばせるのに画像も前後の比較も無い問いと、選択肢に何が変わるかが無い問い、コードの外にスマホで開けないアドレス（`localhost` や `:7443` など）があり、コードの外に開ける `https://` が無い問い（設定例はバッククォートで囲めば通ります）、`.md` を添付した問いは、カードにせず一度だけ送り返します（MCP は `status: "sent_back"`、HTTP は `422 question_gate`）。条件と直し方は [ASKING.md §9](ASKING.md#9-問いの自動チェック差し戻し)、オフにするのは設定画面からです。
- **推奨パターン（全クライアント共通）**：`ask_owner(..., wait: false, idempotencyKey: "<安定キー>")` で即座に `askId` を受け取り、`get_answer({ askId, waitSeconds: 45 })` をループ呼び出しする。
- **`wait: true` でも安全**：既定の `timeoutSeconds: 300`（5 分）や `timeoutSeconds: 600`（10 分）を指定しても、1 回の RPC 呼び出しは最長 **45 秒** で正常応答 `{ status: "pending", askId, expiresAt, waitedSeconds, hint }` を返します（stdio では 15 秒ごとに `notifications/progress` ハートビートも送信。`expiresAt` が未来に残っている間は `cancelOnTimeout: true` でもカードを消さず、実際に `expiresAt` を過ぎた時点でサーバー側が自動取り下げします）。
- **中断・再起動後の復旧**：保管した `askId` ごとに `get_answer({ askId, waitSeconds: 0 })` で再確認します。ID を探すときは `list_asks({ session, status: "all" })` を使います（`limit` は `1..100` に丸め）。未回答だけを返す `pending` では、すでに届いたコメントや聞き返しが見つかりません。同じエージェント名で同じ `idempotencyKey` を付けて再送すれば重複カードを作らず既存カードを返します（`deduplicated: true`、未回答および直近 500 件の保持済み確定カードで有効）。
- クライアント側のタイムアウトを明示的に延ばしている場合（例：Codex の `tool_timeout_sec`、Claude Code の `MCP_TOOL_TIMEOUT`）は、`SWIPEDUCK_MCP_MAX_WAIT_SECONDS` を最大 `120` まで引き上げることもできます。未回答時は `get_answer({ askId, waitSeconds: 45 })`（または設定した上限値）で継続します。

期限切れでもカードはデッキに残ります。不要になったら `cancel_ask` で取り下げるか、`cancelOnTimeout: true`（かつ期限到達時）で取り下げられます。期限が来たときの扱い（止める・推奨案で進める・取り下げる）は `onTimeout` でも指定できます（[ASKING.md §8.1](ASKING.md)）。

---

## 1. MCP ツール・リソースとカード拡張

stdio（`bun src/cli.ts mcp`）と Streamable HTTP（`/mcp`）は同じプロトコルハンドラ（`src/mcp/protocol.ts`）を共有し、次の 8 ツールと 1 リソースを提供します。

| 種別 | 名前 / URI | 役割 |
|---|---|---|
| Tool | `ask_owner` | カードを作成してデッキへ載せ、既定（`wait: true`）で待機する（既定のカード期限 `timeoutSeconds: 300`＝5 分・最長 `3600` 秒、1 回の RPC 待機は既定最長 `45` 秒・`SWIPEDUCK_MCP_MAX_WAIT_SECONDS` で `5..120` 秒）。45 秒経過時にまだ `expiresAt` が未来ならカードを消さず `{ status: "pending", askId, expiresAt, waitedSeconds, hint }` を返す。`idempotencyKey`（1〜128 文字）で重複作成を防止。`terms: [{ word, note }]` で辞書の `（言い直し待ち）` 欄も自動補完。 |
| Tool | `get_answer` | `askId` の状態を取得（既定 `waitSeconds: 0` は即時返却）。`waitSeconds > 0`（推奨 `45`、既定では `45` 秒または `SWIPEDUCK_MCP_MAX_WAIT_SECONDS` に丸め）でロングポーリング待機し、未回答時は `{ status: "pending", askId, expiresAt, waitedSeconds, hint }` を返す。 |
| Tool | `list_asks` | 最近の問い合わせを新しい順に一覧取得（`status: "pending" \| "answered" \| "all"` 既定 `"all"`、`session`／`agent` 大文字小文字を区別しない部分一致、整数 `limit` は `1..100` に丸め・既定 20）。タイムアウト・再起動後の `askId` 回収と回答確認に使う。 |
| Tool | `cancel_ask` | 未回答のカードをデッキから取り下げる（`status: "cancelled"`）。回答済みならそのまま返す。 |
| Tool | `get_lexicon` | オーナーの用語辞書を取得（`section: "all" \| "unknown" \| "known"`）。`unknown` の語は平易に言い換えるか `terms` に注を付ける。 |
| Tool | `fill_lexicon_note` | 辞書にすでにある語の `（言い直し待ち）` 欄だけへ平易な説明を書き戻す（既存説明の上書き・新規語追加・`known` 変更は行わない）。 |
| Tool | `react_chat` | チャットの発言に絵文字を 1 つ付ける。取り除くには `action: "remove"` を指定する。対象の選び方は §4.3 を参照。 |
| Tool | `add_lexicon_word` | オーナーが追加を依頼した語、または知らないと示した語だけを説明付きで新規登録する。推測した語の一括追加は禁止。既存語は上書き・回数変更・known からの降格をしない。 |
| Resource | `swipeduck://lexicon` | オーナーの用語辞書を `LEXICON.md` 形式の `text/markdown` として読む。 |

新規登録では `word`（1〜40文字）と `note`（1〜200文字）が必須で、`source`（1〜40文字）は任意です。各欄は1行で、説明には `（言い直し待ち）` や認証情報を入れないでください。`source` を省略すると `SWIPEDUCK_AGENT_NAME` が使われ、使える名前がなければ MCP は `MCP`、HTTP Inbox は `API` を使います。既存語への MCP 呼び出しは `added: false` を返します。説明待ちの語に対しては `fill_lexicon_note` を案内します。

### カードに渡せる構造化フィールド

- **構造化選択肢（`options[]`）**：従来の `detail` 文字列（日本語 `起きること: … ／ Bot: … ／ あなた: … ／ 戻せない（理由）`、英語 `Effect: … ／ Agent: … ／ You: … ／ Irreversible (reason)`）に加えて、各選択肢オブジェクトに `effect`・`agentDoes`（`botDoes` 別名あり）・`youDo`・`reversible`（MCP スキーマでは厳格な `boolean`、サーバー側では互換のため `"yes" | "no" | "unknown"` も受理）・`why` を直接渡せます。`reversible: false` かつ `why` ありで赤い長押し保護カードになります（`why` が無い場合は注意印のみで赤くなりません）。
- **コード・差分ブロック（`code[]`）**：`code: [{ label?, lang?, content }]`（最大 8 ブロック、各 8,000 文字で丸め）。`context` 内の ```` ``` ```` / `~~~` フェンスブロックも自動抽出されます。画面上では折り畳み `<details>` として純粋テキスト（`textContent`）で表示され、HTML としては解釈されません。
- **複数選択（`multi: true`）**：`ask_owner` と `POST /api/inbox/asks` の最上位（`question`/`options` と同じ階層）または `questions[i]` に `multi: true` を付けると、オーナーは選択肢をいくつでもチェックして 1 つの答えとして返せます（選択肢 2 個以上が必要。`false`／省略は単一選択）。選択肢はエージェントが渡した順のまま並び、`recommended` を明示したときだけ推奨バッジが付きます。文面に「（複数選択可）」「select all that apply」などと書かれた問いも複数選択で始まり、単一選択の問いでもオーナーが自分で複数選択に切り替えられます。
- **期限カウントダウン（`expiresAt` / `timeoutSeconds`）**：エポックミリ秒（`expiresAt`）または秒数（`timeoutSeconds`）を指定するとカード上部に残り時間バッジが出ます（5 秒〜7 日に丸め、残り 60 秒以下で強調表示）。

---

## 2. Streamable HTTP MCP（`/mcp`）

SwipeDuck サーバー自身が MCP Streamable HTTP（対応バージョン `2025-11-25`・`2025-06-18`・`2025-03-26`・`2024-11-05`、ステートレス JSON 応答）を `/mcp` で提供しています。

- **`POST /mcp`**：単一またはバッチの JSON-RPC 2.0 メッセージを受け付け、`200 application/json`（通知・レスポンスのみの場合は空ボディ `202`）を返します。`initialize` でネゴシエートしたバージョン（またはリクエストの `MCP-Protocol-Version`）をレスポンスヘッダ `MCP-Protocol-Version` に返します。未対応バージョンは `400`、`Content-Type: application/json` 以外は `415`、64 KiB 超は `413`。クライアント切断（`AbortSignal`）は待機中の `ask_owner` ロングポーリングにも即伝播します。
- **`GET /mcp`**：サーバー起点のストリームを提供しないため `405 Method Not Allowed`（`Allow: POST, DELETE`）。
- **`DELETE /mcp`**：ステートレスのため常に `200 {"ok":true}`。
- **認証と防御**：`/api/inbox/*` と同じ Host 許可リスト＋定数時間 `Authorization: Bearer <inbox-token>` チェックに加え、ブラウザの `Origin` ヘッダが付いている場合は **`Origin` がリクエストの `Host` と完全一致すること**を要求します（不一致は `403 bad_origin`、DNS リバインディング／クロスオリジン操作を遮断）。
- **リモート／Tailscale 越しの利用**：非ループバックから `/mcp` へつなぐ場合は、必ず `tailscale serve` や認証付き HTTPS リバースプロキシで TLS を終端し、サーバー起動時に `SWIPEDUCK_ALLOWED_HOSTS="deck.example.com"` を設定してください（平文 HTTP で Bearer トークンを流さない）。

### Streamable HTTP のクライアント設定例

**Claude Code：**

```bash
claude mcp add --transport http swipeduck http://127.0.0.1:4177/mcp \
  --header "Authorization: Bearer $(cat ~/.swipeduck/inbox-token)"
```

**Cursor（`.cursor/mcp.json`）：**

```json
{
  "mcpServers": {
    "swipeduck": {
      "url": "http://127.0.0.1:4177/mcp",
      "headers": {
        "Authorization": "Bearer <TOKEN_FROM_~/.swipeduck/inbox-token>"
      }
    }
  }
}
```

**`curl` で `/mcp` を単体検証：**

```bash
TOKEN="$(cat ~/.swipeduck/inbox-token)"
curl -sS -X POST http://127.0.0.1:4177/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}'

curl -sS -X POST http://127.0.0.1:4177/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-06-18" \
  -d '{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"swipeduck://lexicon"}}'
```

---

## 3. 対応 27 ツールの接続ガイド（コピペ設定例）

SwipeDuck は公式ブランドアイコン（26 ブランド × Light/Dark ＝ 52 SVG）とあわせて、次の **27 ツール**を接続方式ごとに明確に分けてサポートします。ローカル実行ツールは公開 URL や OAuth なしでそのままつながり、クラウド／VM 実行ツールは必要な Tailscale Serve（tailnet 限定）や HTTPS トンネル要件とセキュリティ注意点を明記しています。

| 区分 | 件数 | 対象ツール | 接続方式・ネットワーク要件 |
|---|---:|---|---|
| **Native 統合** | 1 | `Orca` | ローカル `orca` CLI（`SWIPEDUCK_PROVIDERS=auto` で自動統合。MCP 設定不要） |
| **Local Direct MCP** | 21 | `Claude Code` / `Claude Desktop` / `OpenAI Codex` / `Cursor`（`Grok Build` 名も対応） / `Google Gemini CLI` / `Google Antigravity` / `GitHub Copilot` / `Zed` / `Windsurf` / `Cline` / `OpenCode` / その他の対応エージェント（`Meta Muse`・`Devin`・`OpenClaw`・`Hermes`・`T3 Code`・`Conductor`・`Amp`・`Factory`・`Kiro`・`Goose`） | ローカル Stdio MCP（`bun /path/to/swipeduck/src/cli.ts mcp`）またはループバック Streamable HTTP（`http://127.0.0.1:4177/mcp`）。**公開 URL・OAuth 不要** |
| **Cloud Agents via Tunnel / Tailscale** | 5 | `Hark / Hark Pro`（Tailscale Serve・`tailnet only`） / `Grok Bot` / `Grok` / `OpenAI / ChatGPT` / `OpenAI Dots` | クラウド／VM 側からローカル SwipeDuck へ到達するための Tailscale Serve（private tailnet）または HTTPS トンネルが必要（下記 3.3 に要件と注意点を明記） |

> **全 27 ツール共通のアイコン自動認識**: `SWIPEDUCK_AGENT_NAME`（または `ask_owner` の `agent`）に各ツール名を指定すると、対応する公式 Light/Dark ブランドアイコンが自動適用されます（Orca の `~/.orca/bots/<slug>/bot.json` に独自アバターがある場合はそちらが常に優先されます）。

---

### 3.1 Native 統合（1 ツール）

#### 1. Orca

`orca` CLI が `PATH` に通っている環境で `bun src/cli.ts start` を起動するだけで、Orca Bot の `needs-you` キューと進行中ステータスが自動的に同じデッキへ統合されます（MCP 登録は不要）。

```bash
# 任意: orca のパスや送信者ハンドルを明示する場合
SWIPEDUCK_ORCA_BIN="$(which orca)" SWIPEDUCK_ORCA_FROM="swipeduck" bun src/cli.ts start
```

- カスタムアバター（`~/.orca/bots/<slug>/bot.json` の `mascot:` / `upload:` / `emoji:`）が常に最優先され、未設定の `Orca` / `orca-cli` には公式 Orca マークが付きます。

---

### 3.2 Local Direct MCP（21 ツール — 公開 URL・OAuth 不要）

すべて手元のマシン上で完結し、`~/.swipeduck/inbox-token` を stdio ブリッジが自動参照するため、設定ファイルに秘密鍵を書かずに接続できます。

#### Google

##### 2. Google Antigravity

エージェント画面の「…」→ **MCP Servers → Manage MCP Servers → View raw config** で `mcp_config.json` を開き、次を追加します。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Google Antigravity" }
    }
  }
}
```

保存後、`swipeduck` と 8 つのツール（および `swipeduck://lexicon` リソース）が表示されれば完了です（180 秒タイムアウト下でも 45 秒上限の待機スライスにより安全に継続できます）。

##### 3. Google Gemini CLI

```bash
gemini mcp add swipeduck -e SWIPEDUCK_AGENT_NAME="Gemini CLI" -- bun /path/to/swipeduck/src/cli.ts mcp
gemini mcp list
```

`~/.gemini/settings.json`（またはプロジェクトの `.gemini/settings.json`）に直接書く場合：

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Gemini CLI" }
    }
  }
}
```

#### Anthropic

##### 4. Claude Code

```bash
claude mcp add swipeduck -e SWIPEDUCK_AGENT_NAME="Claude Code" -- bun /path/to/swipeduck/src/cli.ts mcp
claude mcp list        # swipeduck: ... - ✓ Connected
```

プロジェクト共有の `.mcp.json`（T3 Code や Conductor 等のワークスペース共有でも再利用可）：

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Claude Code" }
    }
  }
}
```

長く待たせる場合は起動シェルで `MCP_TOOL_TIMEOUT`（ミリ秒）を延ばせます（既定の 45 秒スライス＋`get_answer` ループなら変更不要）。

##### 5. Claude Desktop

macOS の `~/Library/Application Support/Claude/claude_desktop_config.json`（Windows は `%APPDATA%\Claude\claude_desktop_config.json`）に追加して Claude Desktop を再起動します。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Claude Desktop" }
    }
  }
}
```

#### OpenAI

##### 6. OpenAI Codex

[Codex で回答とコメントを回収する（docs/CODEX.md）](CODEX.md)には、複数のカードを並行して扱う手順と、作業先の `AGENTS.md` に貼れる例があります。

通常のMCPでは、回答を待っている呼び出しに結果が返ります。待機を終えた会話は自動で再開しません。長い待ち時間には同じ `askId` で `get_answer` を繰り返すか、後で回答を読み直します。開発版の[専用会話での再開](CODEX-DESK.md)は、明示的に作成した一問だけが対象です。

```bash
codex mcp add swipeduck --env SWIPEDUCK_AGENT_NAME="OpenAI Codex" -- bun /path/to/swipeduck/src/cli.ts mcp
codex mcp list
```

`~/.codex/config.toml` に直接書く場合：

```toml
[mcp_servers.swipeduck]
command = "bun"
args = ["/path/to/swipeduck/src/cli.ts", "mcp"]
env = { SWIPEDUCK_AGENT_NAME = "OpenAI Codex" }
# 任意: 長時間ツール待機を許可する場合
tool_timeout_sec = 3700
```

#### Cursor

##### 7. Cursor

`~/.cursor/mcp.json`（全プロジェクト共通）またはプロジェクト直下の `.cursor/mcp.json` に追記します（`SWIPEDUCK_AGENT_NAME` に `"Cursor"` または `"Grok Build"` を指定すると対応するアイコンが表示されます）。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Cursor" }
    }
  }
}
```

Settings → MCP で `swipeduck` が有効になり、8 ツールが並べば完了です。

#### その他の対応エージェント（自律型・個人クラウド・ワークスペース向け）

以下のツールは特化環境や個人クラウド・マルチワークスペース構成向けの接続例です。Claude Code / Codex / Cursor などの主要ツールだけを使う場合は読み飛ばして構いません。

##### 8. Meta Muse（ローカル `muse` CLI ＋ Cloud/VM via Tailscale Serve）

**方式 A — ローカル `muse` CLI（Stdio MCP、公開 URL・OAuth 不要）：**

```bash
muse mcp add swipeduck -e SWIPEDUCK_AGENT_NAME="Meta Muse" -- bun /path/to/swipeduck/src/cli.ts mcp
muse mcp get swipeduck
```

**方式 B — Cloud / VM 環境から Tailscale Serve（`tailnet only`）経由で接続（疎通検証済み）：**

ローカル側で SwipeDuck をループバック起動したまま Tailscale Serve（公開 Funnel ではなく同一 tailnet 内限定）を張り、Cloud/VM 上の Meta Muse から **HTTP Inbox** または **Streamable HTTP MCP** で直接呼び出します。

```bash
# ローカル Mac / ホスト側（tailnet のみへ HTTPS 公開・インターネット非公開）
tailscale serve --bg --https=7443 http://127.0.0.1:4177
SWIPEDUCK_PUBLIC_URL="https://<your-host>.ts.net:7443" bun src/cli.ts start
```

- **HTTP Inbox（`POST /api/inbox/asks` ＋ `GET .../wait`）：**

```bash
BASE="https://<your-host>.ts.net:7443"
TOKEN="<token>"

ASK_ID="$(curl -sS -X POST "$BASE/api/inbox/asks" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "agent": "Meta Muse",
    "title": "本番マイグレーションを実行しますか？",
    "decide": "ステージング検証済みのスキーマ変更を本番へ適用するか",
    "question": "このまま進めますか？",
    "options": [
      { "label": "今すぐ適用", "effect": "本番 DB へマイグレーション実行", "reversible": false, "why": "カラム削除を伴うためロールバック不可" },
      { "label": "いったん保留", "effect": "ステージングのまま待機", "reversible": true }
    ]
  }' | jq -r '.id')"

curl -sS "$BASE/api/inbox/asks/$ASK_ID/wait?timeoutMs=60000" \
  -H "Authorization: Bearer $TOKEN"
```

- **Streamable HTTP MCP（`POST /mcp`）：**

```bash
curl -sS -X POST "https://<your-host>.ts.net:7443/mcp" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -H "MCP-Protocol-Version: 2025-06-18" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "ask_owner",
      "arguments": {
        "agent": "Meta Muse",
        "title": "リリース確認",
        "decide": "v1.5 を公開するか",
        "question": "公開してよいですか？",
        "options": [{ "label": "公開する" }, { "label": "待つ" }],
        "wait": false
      }
    }
  }'
```

##### 9. Devin（Devin Desktop / CLI）

Devin CLI で登録する場合：

```bash
devin mcp add swipeduck --env SWIPEDUCK_AGENT_NAME="Devin Desktop" -- bun /path/to/swipeduck/src/cli.ts mcp
```

Devin Desktop の MCP 設定 JSON（Settings → MCP Servers）に直接追加する場合：

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Devin Desktop" }
    }
  }
}
```

> クラウド版 Devin から手元の SwipeDuck へ送る場合は、下記「3.3 Cloud Agents via Tunnel」と同様に **`/mcp` パスのみを転送し他パスを 404 で遮断する** HTTPS トンネル＋`POST /mcp`（Bearer 認証）を使用してください（ポート全体の公開転送は禁止）。

##### 10. OpenClaw

```bash
openclaw mcp add swipeduck --command bun --arg /path/to/swipeduck/src/cli.ts --arg mcp --env SWIPEDUCK_AGENT_NAME=OpenClaw
openclaw mcp probe     # swipeduck のツール 8 つが出る
```

##### 11. Hermes（Nous Research）

`~/.hermes/config.yaml` の `mcp_servers` セクションに追加します（CLI が使える場合は `hermes mcp add` でも登録可）：

```yaml
mcp_servers:
  swipeduck:
    command: bun
    args:
      - /path/to/swipeduck/src/cli.ts
      - mcp
    env:
      SWIPEDUCK_AGENT_NAME: Hermes
```

```bash
# CLI から登録・テストする場合
hermes mcp add swipeduck --command bun --env SWIPEDUCK_AGENT_NAME=Hermes --args /path/to/swipeduck/src/cli.ts mcp
hermes mcp test swipeduck
```

#### Multi-Agent Orchestrators & Workspaces（ローカル）

##### 12. T3 Code（ワークスペース共有 MCP）

T3 Code はプロジェクト共有の `.mcp.json`（Claude Code / Codex プロバイダ設定を継承）に加え、**Settings → Providers → MCP servers** からも直接追加できます。

| 欄 | 値 |
|---|---|
| Name | `swipeduck` |
| Command | `bun` |
| Arguments | `/path/to/swipeduck/src/cli.ts mcp` |
| Environment | `SWIPEDUCK_AGENT_NAME=T3 Code` |

ワークスペース直下の `.mcp.json` で共有する場合：

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "T3 Code" }
    }
  }
}
```

##### 13. Conductor（ワークスペース共有 MCP）

Conductor は各ワークツリー内でベースエージェント（Claude Code / Codex 等）の MCP 設定をそのまま読み込みます。リポジトリ直下の `.mcp.json`（または `~/.claude.json` / `~/.codex/config.toml`）に `swipeduck` を定義すると、Conductor が起動するすべてのワークスペースへ自動共有されます。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Conductor" }
    }
  }
}
```

#### Coding Agents & AI Editors（ローカル）

##### 14. OpenCode

```bash
opencode mcp add swipeduck --global --env SWIPEDUCK_AGENT_NAME=OpenCode -- bun /path/to/swipeduck/src/cli.ts mcp
opencode mcp list
```

`opencode.json`（または `~/.config/opencode/opencode.json`）に直接書く場合：

```json
{
  "mcp": {
    "swipeduck": {
      "type": "local",
      "command": ["bun", "/path/to/swipeduck/src/cli.ts", "mcp"],
      "environment": { "SWIPEDUCK_AGENT_NAME": "OpenCode" },
      "enabled": true
    }
  }
}
```

##### 15. GitHub Copilot

VS Code のワークスペース `.vscode/mcp.json`（またはユーザー設定の `mcp.json`）に追加します。

```json
{
  "servers": {
    "swipeduck": {
      "type": "stdio",
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "GitHub Copilot" }
    }
  }
}
```

##### 16. Zed

`~/.config/zed/settings.json` の `context_servers` に追加します（Zed の 60 秒ツールタイムアウトに対しても、SwipeDuck 側の 45 秒スライス上限で安全に待機できます）。

```json
{
  "context_servers": {
    "swipeduck": {
      "source": "custom",
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Zed" }
    }
  }
}
```

##### 17. Amp（Sourcegraph）

```bash
amp mcp add swipeduck --env SWIPEDUCK_AGENT_NAME="Amp" -- bun /path/to/swipeduck/src/cli.ts mcp
```

`~/.config/amp/settings.json` に直接書く場合：

```json
{
  "amp.mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Amp" }
    }
  }
}
```

##### 18. Factory（Droid）

```bash
droid mcp add swipeduck --env SWIPEDUCK_AGENT_NAME="Factory Droid" -- bun /path/to/swipeduck/src/cli.ts mcp
```

`~/.factory/mcp.json`（またはプロジェクトの `.factory/mcp.json`）に直接書く場合：

```json
{
  "mcpServers": {
    "swipeduck": {
      "type": "stdio",
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Factory Droid" }
    }
  }
}
```

##### 19. Kiro（AWS）

`~/.kiro/settings/mcp.json`（またはワークスペースの `.kiro/settings/mcp.json`）に追加します。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Kiro" }
    }
  }
}
```

##### 20. Goose（Block）

`~/.config/goose/config.yaml` の `extensions` に追加します。

```yaml
extensions:
  swipeduck:
    name: SwipeDuck
    type: stdio
    enabled: true
    cmd: bun
    args:
      - /path/to/swipeduck/src/cli.ts
      - mcp
    envs:
      SWIPEDUCK_AGENT_NAME: Goose
```

##### 21. Windsurf

`~/.codeium/windsurf/mcp_config.json`（Cascade → MCP Servers → View raw config）に追加します。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Windsurf" }
    }
  }
}
```

##### 22. Cline

Cline の **MCP Servers → Configure MCP Servers**（`cline_mcp_settings.json`）に追加します。

```json
{
  "mcpServers": {
    "swipeduck": {
      "command": "bun",
      "args": ["/path/to/swipeduck/src/cli.ts", "mcp"],
      "env": { "SWIPEDUCK_AGENT_NAME": "Cline" }
    }
  }
}
```

---

### 3.3 Cloud Agents via Tunnel / Tailscale（5 ツール — HTTPS トンネル／Tailscale 要件あり）

クラウドやリモート VM 上で実行されるエージェントは手元の `127.0.0.1:4177` へ直接到達できないため、**Tailscale Serve（`tailnet only`）** または **暗号化された HTTPS トンネル**経由でローカル SwipeDuck へ接続します。SwipeDuck 本体は常にループバック（`127.0.0.1:4177`）にバインドしたままにしてください。

#### 23. Hark / Hark Pro（Cloud/VM via Tailscale Serve — `tailnet only`・疎通検証済み）

Hark / Hark Pro のクラウド／VM エージェント環境では、ローカル SwipeDuck を **Tailscale Serve（同一 tailnet 内のみ到達可能、インターネット非公開）** で終端し、**HTTP Inbox** または **Streamable HTTP MCP（`/mcp`）** から `Authorization: Bearer <token>` で接続します（`agent` に `"Hark"` / `"Hark Pro"` / `"hark-pro"` / `"Hark Agent"` を指定すると、Light / Dark 両対応の公式 Hark マークが自動表示されます）。

1. **ローカル側で Tailscale Serve（`tailnet only`）と SwipeDuck を起動**：
   ```bash
   # 同一 tailnet の端末・VM からのみ HTTPS 到達（公開 Funnel は不要）
   tailscale serve --bg --https=7443 http://127.0.0.1:4177

   # ホスト名を SWIPEDUCK_PUBLIC_URL に渡すと allowedHosts へ自動登録される
   SWIPEDUCK_PUBLIC_URL="https://<your-host>.ts.net:7443" bun src/cli.ts start
   ```
2. **Hark / Hark Pro 側から HTTP Inbox で送信・待機**：
   ```bash
   BASE="https://<your-host>.ts.net:7443"
   TOKEN="<token>"

   ASK_ID="$(curl -sS -X POST "$BASE/api/inbox/asks" \
     -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{
       "agent": "Hark",
       "title": "依存パッケージ更新 PR をマージしますか？",
       "decide": "セキュリティ修正パッチの PR #108 を本番ブランチへ取り込むか",
       "question": "マージしてよいですか？",
       "options": [
         { "label": "マージする", "effect": "CI 通過済みの PR #108 を main へ統合", "reversible": true },
         { "label": "明朝まで待つ", "effect": "PR を Open のまま保留", "reversible": true }
       ]
     }' | jq -r '.id')"

   curl -sS "$BASE/api/inbox/asks/$ASK_ID/wait?timeoutMs=60000" \
     -H "Authorization: Bearer $TOKEN"
   ```
3. **Hark / Hark Pro 側から Streamable HTTP MCP（`/mcp`）で接続**：
   ```bash
   curl -sS -X POST "https://<your-host>.ts.net:7443/mcp" \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -H "MCP-Protocol-Version: 2025-06-18" \
     -d '{
       "jsonrpc": "2.0",
       "id": 1,
       "method": "tools/call",
       "params": {
         "name": "ask_owner",
         "arguments": {
           "agent": "Hark",
           "title": "夜間バッチの実行許可",
           "decide": "キャッシュ再構築ジョブを開始するか",
           "question": "開始しますか？",
           "options": [{ "label": "開始する" }, { "label": "スキップ" }],
           "wait": false
         }
       }
     }'
   ```

   リモート MCP クライアント設定（JSON）で登録する場合：
   ```json
   {
     "mcpServers": {
       "swipeduck": {
         "url": "https://<your-host>.ts.net:7443/mcp",
         "headers": {
           "Authorization": "Bearer <token>"
         }
       }
     }
   }
   ```

> **Tailscale Serve（`tailnet only`）の利点**: `tailscale funnel` と異なりインターネットへ公開されないため、同じ tailnet に所属する自分の端末・Cloud/VM からのみ HTTPS 到達できます。トークンは `~/.swipeduck/inbox-token`（256-bit、`0600`）を環境変数・シークレットマネージャ経由で渡し、リポジトリやログには決して保存しないでください（**Meta Muse の Cloud/VM 環境**でも `"agent": "Meta Muse"` として同一手順が利用できます）。

#### 24. Grok Bot & 25. Grok（Remote Streamable HTTP `/mcp` via Path-Scoped HTTPS Tunnel）

Grok Bot や Grok のカスタム MCP 接続では、SwipeDuck の Streamable HTTP エンドポイント（`POST /mcp`）**のみ**を公開 HTTPS トンネル経由で公開し、`Authorization: Bearer <token>` で認証します。

> **重要（禁止例 — ポート全体転送は絶対に行わないこと）**:
> SwipeDuck のブラウザ操作画面（`/`・`/api/queue`・`/api/decide` 等）はローカル／所有者専用ネットワーク前提であり、画面自体にログイン認証はありません。以下のような **ポート全体転送（ルート `/` を含む転送）は未認証のブラウザ操作画面全体をインターネットへ露出する重大な危険** があるため **厳禁** です：
> - 禁止例 1: `tailscale funnel --bg http://127.0.0.1:4177`（`/` 全体がインターネットへ露出）
> - 禁止例 2: `cloudflared tunnel run --url http://127.0.0.1:4177 <your-tunnel-name>`（`/` 全体がインターネットへ露出）
>
> 公開トンネルを使う場合は、必ず **パスを `/mcp` のみに厳格限定し、それ以外のすべてのパスを `404` で遮断** してください（`/mcp` 自体は `Authorization: Bearer <token>` 必須です）。

1. **公開ホスト名を許可リストへ追加して SwipeDuck を起動**（ループバック維持）：
   ```bash
   SWIPEDUCK_ALLOWED_HOSTS="swipeduck.example.com" bun src/cli.ts start
   ```
2. **`/mcp` パス限定＋他パス 404 遮断で HTTPS トンネルを構成**（Tailscale Funnel または Cloudflare Tunnel のいずれか）：
   ```bash
   # 安全な例 A: Tailscale Funnel（--set-path=/mcp で /mcp のみ転送し、他パスは未公開 404 にする）
   tailscale funnel --bg --set-path=/mcp http://127.0.0.1:4177/mcp
   tailscale funnel status   # /mcp のみがマップされていることを必ず確認
   ```

   ```yaml
   # 安全な例 B: Cloudflare Tunnel（~/.cloudflared/config.yml で ^/mcp$ のみ許可し、末尾 catch-all で 404 遮断）
   tunnel: <your-tunnel-id>
   credentials-file: /path/to/<your-tunnel-id>.json
   ingress:
     - hostname: swipeduck.example.com
       path: ^/mcp$
       service: http://127.0.0.1:4177
     - service: http_status:404
   ```
   ```bash
   cloudflared tunnel run <your-tunnel-name>
   ```
   設定後は必ず別回線または `curl -i https://swipeduck.example.com/` で `/` が `404` になること、および認証なしの `POST /mcp` が `401` になることを確認してください。

3. **Grok Bot / Grok の Remote MCP 設定に入力**：
   - **Endpoint URL**: `https://swipeduck.example.com/mcp`（Tailscale Funnel の場合は `https://<your-node>.<your-tailnet>.ts.net/mcp`）
   - **Transport**: Streamable HTTP
   - **Header**: `Authorization: Bearer <OUTPUT_OF_bun_src/cli.ts_token_--print>`
   - **推奨 Agent 名**: `Grok Bot`（または `Grok` — `ask_owner` の `agent` 引数に指定）

> **セキュリティ上の注意（トークン管理とローテーション）**:
> - 公開トンネル上では `/` や `/api/*` を絶対に転送しないでください。`/mcp` のみに限定してはじめて Bearer 認証境界が機能します。
> - トークンは必ず 256-bit 以上（`~/.swipeduck/inbox-token` の既定値）を使い、平文 HTTP では決して流さないでください。
> - トークン漏洩の疑いがある場合やクラウド連携を終了した際は、トンネルを停止したうえで `~/.swipeduck/inbox-token` を削除し `swipeduck start` で再発行（ローテーション）してください。

#### 26. OpenAI / ChatGPT & 27. OpenAI Dots（OpenAI 公式 Secure MCP Tunnels）

ChatGPT（Web / Desktop）および OpenAI Dots から手元の SwipeDuck へ接続する場合、**インバウンドポートを開けずに** OpenAI 公式の **[OpenAI Secure MCP Tunnels](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels/)** でアウトバウンド中継できます。

1. **ローカル SwipeDuck をループバックで起動**（公開ホスト設定やポート開放は不要）：
   ```bash
   SWIPEDUCK_AGENT_NAME="OpenAI Dots" bun src/cli.ts start
   ```
   （または `~/.swipeduck/config.env` に `SWIPEDUCK_AGENT_NAME="OpenAI Dots"` もしくは `"ChatGPT"` を設定しておくと公式 OpenAI ブランドアイコンが付きます）
2. **OpenAI 公式ガイドに従ってトンネルを作成し、`tunnel-client` を起動**：
   - 最新オプションと認証フローは [OpenAI Secure MCP Tunnels 公式ドキュメント](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels/) を参照し、発行された `--tunnel-id` を指定してください。
   - **推奨（ローカル stdio 経由・`--mcp-command`）**: `tunnel-client` の `--tunnel-id` と `--mcp-command` で `bun /path/to/swipeduck/src/cli.ts mcp` を直接起動する構成を推奨します。stdio ブリッジが `~/.swipeduck/inbox-token`（`0600`）を内部で直接読み込むため、**Bearer トークンがシェル引数（`argv` / `ps`）やコマンド履歴へ一切露出しません**。
   - **HTTP 経由（`--mcp-server-url`）を使う場合**: 転送先は必ずループバックの `http://127.0.0.1:4177/mcp` に限定し、トークンをコマンドライン引数（`argv`）へ直接展開しないでください（環境変数・シークレットファイル経由のヘッダ設定等、公式ドキュメントが定める安全な渡し方を使用してください）。
3. **ChatGPT / OpenAI Dots の Connector（MCP）設定で作成したトンネルを紐付け**ます。
   - すべての通信はローカルマシンからのアウトバウンド接続で張られるため、ルーターのポート開放や公開ドメインは不要です。利用しないときはトンネルプロセスを終了してください。

---

### 3.4 Stdio MCP サーバー単体で確かめる

stdout には JSON-RPC 行だけが出ます（ログは stderr）。

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"resources/list"}' \
  | bun /path/to/swipeduck/src/cli.ts mcp
```

`ask_owner` の結果は、読める要約（`content[0].text`）と構造化データ（`structuredContent`）の両方で返ります。

```json
{
  "askId": "3f1c…",
  "status": "answered",
  "answers": [{ "q": 0, "prompt": "どこへデプロイしますか？", "option": 0, "label": "ステージング", "kind": "reply" }],
  "note": "金曜は避けて",
  "held": false,
  "via": "swipe-right"
}
```

`status` は `answered`／`clarify`／`comment`／`cancelled`／`pending` のいずれかです。

複数選択の答えは、既存の項目を変えずに項目を足す形で返ります。`option` は `null`、`label` は選んだ選択肢を `, ` でつないだ文字列です。追加の `multi: true`、`options`（選択肢の番号。エージェントが渡した順）、`labels`、`multiBy` を読めば、どれが選ばれたかを判別できます。`multiBy` は複数選択にした主体を表し、`ask`（`multi: true` 指定）、`hint`（文面から判定）、`owner`（オーナーが切り替え）のいずれかです。`hint`／`owner` のときは、Orca 向けの本文にも注記が 1 行入ります。

```json
{
  "answers": [{ "q": 0, "prompt": "次のリリースに入れる機能は？", "option": null, "label": "オフライン同期, タグの一括編集", "kind": "reply", "multi": true, "options": [0, 2], "labels": ["オフライン同期", "タグの一括編集"], "multiBy": "ask" }],
  "via": "multi"
}
```

`status` が `clarify` のときは、オーナーはまだ決めていません。`clarify.request` のとおりに問いを直し、出し直してください。`discuss` があればチャットで考えを伝え、返事を待たずにおすすめと選択肢を添えた新しいカードを出します（理由ごとの直し方は [ASKING.md §6](ASKING.md#6-分からんが届いたとき言い直しの依頼)）。

```json
{
  "status": "clarify",
  "clarify": {
    "reason": "visual",
    "reasons": ["visual", "verify"],
    "visualStyle": "compare",
    "lang": "ja",
    "reasonText": "画面・図で見たい（比較画像）、本当に大丈夫？ 調べ直して",
    "request": "次のとおり直して、選択肢付きのカードで問いを出し直してください。\n1. 実物を直接添付して出し直す（縮小の詰め込みはしない）。比較画像: 1 案 1 枚・原寸。\n2. 確かめたことと、まだのことを分けて書く。抜けを別の目で探し、足りない所は一次情報や実測で調べ直して、出典を付ける。そのうえで、推しを 1 つ示す。",
    "unknownTerms": [],
    "note": null
  }
}
```

`reasons` は選ばれた理由の全部で、`term`／`visual`／`why`／`access`／`consequence`／`verify`／`discuss`／`remix`／`reframe` のうち、選ばれた物が 1 つ以上入ります（古い画面から届いた分や以前の記録には、今は選べない `dense` が入ることや、`context` が 1 つだけ入ることがあります）。`reason` は、それを `term`／`consequence`／`context`／`visual` の 1 つで表した値です。`visualStyle`（`auto`／`compare`／`illustration`／`video`／`prototype`）は `visual` があるときだけ入ります。古い記録には `reasons`・`visualStyle`・`lang` がありません。`view: "minimal"` では `lang` と `reasonText` を省き、`request` は残します。

---

## 4. HTTP Inbox & 追加 API

### 4.1 エージェント向け HTTP Inbox（Bearer 認証）

```bash
TOKEN="$(cat ~/.swipeduck/inbox-token)"
[ -n "$TOKEN" ] && echo "token set"
BASE=http://127.0.0.1:4177
```

カードを積む（構造化選択肢・コード差分・カウントダウン期限付き）：

```bash
curl -sS -X POST "$BASE/api/inbox/asks" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "agent": "BuildBot",
    "title": "v1.4 のリリース",
    "decide": "v1.4 を今日リリースするか",
    "stopped": "リリースノートの公開",
    "reassurance": "CI は全部通っている",
    "terms": [{ "word": "RC", "note": "リリース前の最終確認版" }],
    "code": [{ "label": "release.diff", "lang": "diff", "content": "@@ -1 +1 @@\n-version = 1.3.0\n+version = 1.4.0" }],
    "timeoutSeconds": 600,
    "question": "今日出しますか？",
    "options": [
      { "label": "今日出す", "effect": "本番に公開される", "agentDoes": "タグを切って配信", "youDo": "何もしない", "reversible": false, "why": "利用者に配られるため戻せない" },
      { "label": "明日にする", "effect": "RC のまま置く", "reversible": true }
    ],
    "recommended": 1,
    "links": [{ "title": "CI", "url": "https://ci.example.com/run/42" }],
    "session": "release v1.4"
  }'
# -> 201 {"ok":true,"id":"<askId>","cardId":"inbox:<askId>","itemNumber":1,"ask":{...},"warnings":[]}
```

複数選択のカードを積む（選んだ選択肢は `answers[0].options` / `labels` で返る）：

```bash
curl -sS -X POST "$BASE/api/inbox/asks" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agent":"PlannerBot","title":"次のリリースの範囲","question":"入れる機能はどれですか？","options":[{"label":"オフライン同期","detail":"圏外でも編集できる。3日"},{"label":"共有リンク","detail":"閲覧専用で渡せる。1日"},{"label":"タグの一括編集","detail":"整理が速くなる。半日"}],"multi":true}'
```

答えを待つ・読む・取り下げる・用語辞書を読む：

```bash
# 決まった瞬間に返る（1 回上限 120 秒。pending なら繰り返す）
curl -sS "$BASE/api/inbox/asks/<askId>/wait?timeoutMs=60000" -H "Authorization: Bearer $TOKEN"

# 1 件取得 / フィルタ付き一覧取得（新しい順）
curl -sS "$BASE/api/inbox/asks/<askId>" -H "Authorization: Bearer $TOKEN"
curl -sS "$BASE/api/inbox/asks?status=all&session=release&limit=20" -H "Authorization: Bearer $TOKEN"

# 未回答の取り下げ
curl -sS -X DELETE "$BASE/api/inbox/asks/<askId>" -H "Authorization: Bearer $TOKEN"

# オーナーの用語辞書を読む
curl -sS "$BASE/api/inbox/lexicon" -H "Authorization: Bearer $TOKEN"
# -> {"ok":true,"persistent":true,"path":"~/.swipeduck/lexicon.md","unknown":[...],"known":[...],"entries":[...]}

# オーナーが追加を依頼した語、または知らないと示した語を説明付きで1件登録
curl -sS -X POST "$BASE/api/inbox/lexicon" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"word":"Cloudflare D1","note":"Cloudflare が提供する SQLite ベースのデータベースです。","source":"AgentName#12"}'
# -> 201 {"ok":true,"added":true,"status":"added","entry":{...},"persistent":true,...}
# 既存語は 409 already_exists。説明待ちの語には fill_lexicon_note / PATCH を使う

# 辞書の「（言い直し待ち）」欄だけへ安全に説明を書き戻す（既存説明の上書き・新規語追加・known変更は不可）
curl -sS -X PATCH "$BASE/api/inbox/lexicon" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"word":"OIDC","note":"鍵を配らずに本人確認を済ませる仕組み"}'
# 複数まとめて埋める場合は {"notes":[{"word":"OIDC","note":"..."}]}（最大 50 件）
# -> {"ok":true,"updated":["OIDC"],"skipped":[],"persistent":true,"path":"...","unknown":[...],"known":[...],"entries":[...]}
```

#### `POST /api/inbox/asks` で送れる欄

| 欄 | 型 | 意味 |
|---|---|---|
| `title` | 文字列（必須・200 字まで） | カードの見出し |
| `agent` | 文字列 | 表示名（既定 `SWIPEDUCK_AGENT_NAME` または `Agent`）。対応 27 ツール（26 ブランド）には Light/Dark 両対応の公式 SVG ブランドアイコンが付く |
| `decide`・`stopped`・`reassurance` | 文字列 | 決めること・止まっているもの・安心材料（層 1） |
| `terms` | `[{ word, note }]`（12 個まで） | 用語の注（辞書に `（言い直し待ち）` で入っている語と一致すると自動で説明を埋める） |
| `context` | 文字列 | 原文（層 3）。```` ``` ```` フェンスブロックは自動で `code` にも抽出される |
| `code` | `[{ label?, lang?, content }]`（8 個まで） | 折り畳みコード／差分ブロック（純粋テキスト表示） |
| `expiresAt` / `timeoutSeconds` | 数値（エポック ms / 秒） | カードの残り時間カウントダウン（5 秒〜7 日に丸め） |
| `cancelOnTimeout` | 真偽値 | `true` かつ期限ありのとき、`expiresAt` 到達後にサーバー側で自動取り下げ（`status: "cancelled"`、既定 `false`） |
| `onTimeout` | 文字列 | 期限までに返事がないときの扱い: `"stop"`・`"recommended"`・`"cancel"`（＝`cancelOnTimeout: true`）・`"renotify"`（期限到来時に 1 回だけ再通知しカードを残す）。付けなければ期限後も待ち続ける。終了系の結果は `resolution.reason: "expired"` と `appliedDefault`（[ASKING.md §8.1](ASKING.md)） |
| `priority` | 文字列 | 通知の優先度（任意）: `"high"`（まとめを飛ばし即通知）・`"normal"`（既定）・`"low"`（カード一覧には表示するがプッシュ通知せずまとめ件数にも含めない）。不正値は `400 bad_priority` |
| `question`・`options`・`recommended` | 文字列・`[{ label, detail?, effect?, agentDoes?, botDoes?, youDo?, reversible?, why? }]`・番号 | 問いが 1 つのとき |
| `questions` | `[{ prompt, options?, recommended? }]`（8 個まで） | 問いが複数のとき（連続質問） |
| `media` | `[{ path, name? }]` | 手元のファイル（絶対パス）。許可ディレクトリ内の画像・動画・音声・PDF のみ |
| `links` | `[{ kind?, title?, url }]` | `http(s)` リンク（userinfo 付きや別スキームは除外） |
| `session` | 文字列 | セッション名ピル（`GET /api/inbox/asks?session=`・`list_asks` で検索可能） |
| `idempotencyKey` | 文字列（1〜128 文字） | 重複作成を防ぐ任意キー（エージェント名ごとに分離、大文字小文字区別なし）。取り下げ（`cancelled`）以外の既存カード（未回答および直近 500 件の保持済み確定カード）があれば新規作成せず `200`＋`deduplicated: true` で返す（サーバー再起動後も有効） |
| `doneMeans` | 文字列 | 完了の定義 |

`id`・`cardId`・`itemNumber` はサーバーが採番します（送信すると `400`）。載せられなかったメディアやリンクは `warnings` に番号のみ出ます。エラー形式は `{ ok: false, code, error }`（`401 unauthorized`、`403 bad_host`/`bad_origin`、`400`、`404`、`429 inbox_full`、`503 store_readonly`/`store_write_failed`）。

### 4.2 ブラウザ・UI 向けライブ API（同一オリジン／CSRF 保護）

| エンドポイント | 認証 | 説明 |
|---|---|---|
| `GET /api/summary?mode=live\|demo` | Host + Origin | Android ウィジェット／通知や Web 稼働モニター向けの軽量スナップショット（`Cache-Control: no-store`）。`{ ok, pendingCount, urgentCount, topCards (最大 5 件, ask <= 120 字), pending, activeWork (最大 8 件), serverTime }` を返す。`pending` は新着の判定用で、通知してよい待ちカードをすべて並べる（`{ cards: [{ id, bot, title?, ask?, irreversible?, expiresAt? }], complete }`、最大 64 KiB。題名と書き出しを出さない設定では `title`／`ask` を付けない。`complete: false` は、応答しない取得元があるか、並べきれなかったことを示す）。Orca CLI が応答不能でも 500 にならず `activeWork: []` にフォールバック（Orca `in-progress` 取得は 12 秒 TTL キャッシュ）。`?mode=demo` または `SWIPEDUCK_DEMO=1` ではデモカードと `BuildBot`／`ReleaseBot` の 2 件のダミー稼働を返す。 |
| `GET /api/connect-qr?url=` | Host + Origin | スマホ・Android アプリ接続用の SVG QR コードを返す（`{ ok, url, svg, note, reachability, requiresTailscale, fallbackUsed }`、`Cache-Control: no-store`）。`?url=` 省略時に Mac のループバック（`127.0.0.1` 等）からアクセスされた場合は `SWIPEDUCK_PUBLIC_URL` → `SWIPEDUCK_ALLOWED_HOSTS` 内の `*.ts.net`（`https://<host>`）→ その他の非ループバックホスト → ループバックの順で自動解決する。`SWIPEDUCK_PUBLIC_URL` が有効ならホスト名も自動で許可リストに入る。パス・クエリ・フラグメントを除去したオリジンのみをエンコードし、`http:`／`https:` 以外・`user:pass@` 付き・許可ホスト外は `400 bad_url` で拒否する。トークンや認証情報は一切含めない。 |
| `GET /api/demo-share/status` | Host + Origin（LIVE 時） | 自宅 Wi-Fi 向け 30 分体験デモ共有の稼働状態（`{ ok, active, url, svg, expiresAt, remainingSec, lanAvailable, note }`）を返す。Demo モード時・体験デモリスナー自身では常に `403 demo_share_disabled`。 |
| `POST /api/demo-share/start` | Host + Origin + `X-SwipeDeck-Token` | 任意 JSON `{ minutes?: number }`（1〜60 分、既定 30 分）で本番と完全分離された LAN 体験デモリスナーを起動（稼働中なら再利用）。RFC1918 LAN IP（`192.168/16`・`10/8`・`172.16/12`）を自動検出し、`127.*`・`169.254.*`・Tailscale CGNAT（`100.64.0.0/10`）は除外する。 |
| `POST /api/demo-share/stop` | Host + Origin + `X-SwipeDeck-Token` | 起動中の LAN 体験デモリスナーを即時停止する（`{ ok: true, active: false }`）。 |
| `GET /api/quick-replies` | Host + Origin | コメントの定型文を返す（`{ ok, quickReplies: { version: 1, hiddenBuiltIns: string[], custom: { id, label, prompt }[] }, readOnly }`）。Demo モード時と `SWIPEDUCK_LIVE=0` では既定値と `readOnly: true` を返し、変更はそのブラウザ内だけに残る。 |
| `PUT /api/quick-replies` | Host + Origin + `X-SwipeDeck-Token` | 定型文を丸ごと置き換える（本文は上の `quickReplies` と同じ形）。`custom` は 24 件まで、`label` は 32 文字まで（空なら `prompt` の先頭 18 文字）、`prompt` は 1〜600 文字で改行を保持。`hiddenBuiltIns` に、なくなった既定の `builtin:think-process`・`builtin:deeper-research` が入っていてもエラーにせず、取り除いて保存する。そのほかの不正な値は `400 bad_quick_replies` で、何も書き込まない。Demo モード時と `SWIPEDUCK_LIVE=0` では `403 read_only`。保存すると、開いているほかの画面へ `quick_replies_changed` が届く。 |
| `GET /api/events` | Host + Origin（LIVE 時） | Server-Sent Events ストリーム。`connected`・`queue_changed`・`ask_created`・`ask_resolved`・`quick_replies_changed`・`ping`（25 秒間隔）を配信。同時接続は最大 32（超過時 `429 too_many_streams`）。Orca が有効な間は接続クライアントが 1 件以上ある間だけ 10 秒ごとに軽量フィンガープリントをポーリングし、0 件で停止。 |
| `GET /api/history?limit=` | Host + Origin（LIVE / Demo） | 最近の回答履歴を新しい順に返す（`{ ok: true, items: HistoryRecord[] }`）。`limit` は 1〜100（既定 20）。Orca 履歴（`~/.swipeduck/history.json`、最大 500 件）と Inbox 確定済み記録を統合。 |
| `GET /api/outcome?requestId=` | Host + Origin | 回答の結果を、任意の冪等キーで照会する。冪等キーは `POST /api/decide`・`/api/clarify`・`/api/comment` の `requestId`（`^[A-Za-z0-9_-]{8,64}$`、不正な値は `400 bad_request_id`）。返り値は `{ ok, state, result?, status?, code?, message? }`。`state` は `sent`・`inflight`・`rejected`・`failed`・`unknown_after_send`・`unknown`（未受信）のいずれか。同じキーの再送は保存済みの結果を `replayed: true` で返し、二重送信しない。別のカードや別の操作に同じキーを使うと `409 request_id_conflict`。Orca 送信が 20 秒タイムアウトで打ち切られた場合は `504 send_unknown` を返し、再送はしない。確認結果は `history.json` に残るため、サーバー再起動後も照会できる。 |
| `POST /api/test-card` | Host + Origin + `X-SwipeDeck-Token` | 疎通確認用の無害なテストカードを 1 枚 Inbox に投入し、SSE へ即通知（`201 { ok, ask, cardId }`）。Inbox 無効時や Demo モード時は `409 inbox_disabled`。 |
| `POST /api/agent/channel/delete` | Host + Origin + `X-SwipeDeck-Token` | オーナーが不要になった永続 Inbox チャット登録を削除する（`{ agent, channel }`、`channel` は 32 桁 hex のハッシュ鍵）。Bearer 認証からは呼び出せない。未受取の `queued` メッセージも同時に取り消され、登録上限（128 件）の枠が解放される。 |

### 4.3 Agent Chat 永続受信箱（`POST /api/inbox/chat` — Bearer 認証）

エージェントが `POST /api/inbox/chat` の `action: "poll"` で登録した会話は `<dataDir>/inbox-channels.json`（`0600`・原子的書き込み）へ永続化されます。サーバー再起動後も登録は復元され、エージェントが未接続（最終 poll から 90 秒超、または再起動直後）の間もオーナーはメッセージを送信できます（SwipeDuck 側で `queued` として永続保存され、次回の poll で確実に受け渡されます）。

- **登録上限と削除**：同時登録の上限は **128 会話**（超過時 `429 channel_limit`）。不要になった登録はオーナー画面の会話切替シート（または `POST /api/agent/channel/delete`、ブラウザ CSRF 保護の内側）から削除できます。ブラウザ側には 32 桁 hex のハッシュ鍵（`channelKey`）のみ返し、生の `channelId` は露出しません。
- **会話ごとの未受取上限**：1 つのオフライン会話が全体ログ上限（500 行）を占有して他会話を `409 chat_full` で詰まらせるのを防ぐため、**会話ごとの未受取（`queued`）上限は 50 件**です（超過時は該当会話のみ `409 channel_queue_full` で拒否し、他会話へは影響しません）。
- **カーソル取得（`since` / `nextCursor`）とロングポーリング（`waitMs`）**：
  - `poll` 応答は `{ ok: true, messages, nextCursor }` を返します。未確認のリアクションがある場合は `events` も返します。
  - 任意の `since` に前回の `nextCursor`（不透明文字列・該当会話専用）を渡すと、その位置より新しい未受取メッセージのみ取得します（別会話や不正なカーソルは `400 bad_cursor`）。
  - 任意の `waitMs`（0〜120,000 ms、上限は `INBOX_WAIT_MAX_MS` = 120 秒）を指定すると、新着がない間だけロングポーリング待機し、オーナー送信が届いた瞬間に即時復帰します。クライアント切断・チャンネル削除・サーバー停止時はタイマーと待機リスナーを即座に解放します。
  - **旧クライアント互換**：`since`・`waitMs` を省略した呼び出し（既存 stdio ブリッジ等）は従来どおり未確認の `queued` メッセージを即時最大 50 件返します。
- **重複防止と分離**：メッセージは `id` で重複排除され、返信は `requestId` による冪等制御（異なる内容での再利用は `409 request_id_conflict`）で 1 通のみ記録されます。カードの回答や他会話とは完全に分離されます。

#### チャットのリアクション

発言ごとに絵文字は1個までです。どちらが付けた絵文字も、新しいものに差し替わります。自分が付けた絵文字をもう一度選ぶと外れます。

オーナーが絵文字を選ぶと、3 秒後または「今すぐ送る」で通知します。「取り消す」で元の表示に戻り、通知は届きません。待機中に会話を閉じる、別の会話に移る、次の絵文字を追加する場合は、先のリアクションをすぐに送ります。送信済みの絵文字を外しても通知は増えません。

Inbox のエージェントが未接続でも、オーナーは絵文字を付けられます。反応はサーバーに保管され、次の `poll` で届きます。受け取る前に絵文字を外しても、保管済みの通知は取り消されません。閉じた会話や停止中の会話では、付いている絵文字の表示だけになります。

- `poll` の `events` に `{ id, type: "reaction", messageId, emoji, excerpt, at }` が届きます。受信後にイベントの `id` を次回の `ack` 配列に含めてください。`messageId` は絵文字が付いた発言の ID です。発言とイベントはカーソルおよび未受取上限を共有します。
- 返信や対応の要否は文脈から判断してください。絵文字に固定の指示はありません。Orca には対象発言の ID と抜粋、絵文字が届きます。
- 絵文字を返すには `POST /api/inbox/chat` に `{ action: "react", agent, channelId, messageId, emoji }` を送ります。自分の反応を外す場合は `remove: true` を追加します。
- MCP では `react_chat({ agent, channel, messageId, emoji })` を使えます。`channel` には登録した `channelId` または会話キーを指定します。接続設定でエージェントが決まる場合は `agent` を省略できます。`messageId` を省略すると、特定できた会話の最新のオーナー発言が対象になります。候補が複数ある場合は会話を指定してください。

### 4.4 エージェント向けヘルス確認と生存表示（`GET /api/inbox/health` — Bearer 認証）

エージェントが `ask_owner` を送る前に SwipeDuck の稼働状態と待機中カード件数、および各エージェントの活動状況を確認するための専用エンドポイントです。既存のオーナー・運用向け `GET /api/health` は変更していません。

```bash
curl -sS "$BASE/api/inbox/health" -H "Authorization: Bearer $TOKEN"
# -> 200 {
#   "ok": true,
#   "version": "0.1.0",
#   "inboxPending": 1,
#   "serverTime": 1766000000000,
#   "activeThresholdMs": 900000,
#   "webhooks": { "configured": 0, "failing": 0 },
#   "agents": [
#     { "agent": "BuildBot", "lastActiveAt": 1765999940000, "liveness": "active", "idleForMs": 60000 }
#   ]
# }
```

- **認証と防御**：`/api/inbox/*` と同じ Host 許可リスト＋定数時間 `Authorization: Bearer <INBOX_TOKEN>` ガードの内側で提供します（未認証・トークン不一致は `401 unauthorized`、許可外 Host は `403 bad_host`、Inbox 無効時は `403 inbox_disabled`、GET 以外は `405 method`）。待ち受けは引き続き `127.0.0.1` のままです。
- **応答の機密分離**：応答 JSON にはトークン・ローカルファイルパス・ホスト名・IP アドレス・秘密情報・カード／メッセージ本文を一切含めません。
- **活動時刻の記録と判定しきい値**：
  - 対象イベント：カード作成（`POST /api/inbox/asks` / MCP `ask_owner`）、回答取得・待機・一覧・取り下げ（`GET /api/inbox/asks/:id`・`/wait`・`?agent=`・`DELETE` / MCP `get_answer`・`list_asks`・`cancel_ask`）、チャット（`POST /api/inbox/chat` の `poll`・`reply`）。
  - 判定しきい値（`AGENT_ACTIVE_WINDOW_MS`）：最終活動時刻から **15 分以内（900,000 ms 以下）** を `"active"`（最近活動）、**15 分超** を `"idle"`（しばらく動きなし）として分類します。同じ判定はオーナー画面の Bot レール・チャットヘッダー・設定一覧および `GET /api/bots` の任意フィールド（`lastActiveAt` / `liveness`）にも反映されます。
  - 保存方式：活動時刻はメモリ上で更新し、**60 秒に 1 回（スロットル）およびサーバー終了時（`dispose()`）** にのみ `<dataDir>/agent-activity.json`（`0600`・一時ファイル経由の原子的置換・シンボリックリンク拒否）へ保存します。破損 JSON を検出した場合は退避して空状態から安全に起動します。
- **共通トークン期間中の注意**：共通トークン（`~/.swipeduck/inbox-token`）で認証している間は `agent` 名は自己申告に基づき、全エージェントの稼働状況と未回答件数を返します。エージェントごとの個別トークン（下記 §4.5）で認証した場合は、認証済みエージェント名で `agentActivity` が記録され、`GET /api/inbox/health` の `agents` と `inboxPending` も自動的にそのエージェント分だけへ絞り込まれます（`authenticatedAgent` フィールド付与）。
- **元に戻す手順（ロールバック）**：
  - 旧クライアントは `GET /api/inbox/health` や `/api/bots` の任意フィールド（`lastActiveAt` / `liveness`）を呼ばなくても従来どおり動作します。
  - 記録済みの活動履歴をリセットしたい場合は、サーバー停止後に `<dataDir>/agent-activity.json` を削除して再起動してください（既存のカード・履歴・チャット登録には影響しません）。なお、既存の未削除カード（`inbox.json`）や永続チャット登録（`inbox-channels.json`）があるエージェントは、再起動時にそれらの作成・最終 poll 時刻から初期値が補完されます。機能自体を戻す場合は本変更のコミットを `git revert` して `bun run build` を再実行すれば完全に元へ戻せます。

---

### 4.5 エージェントごとの個別トークン管理とローテーション

全エージェント共通の `~/.swipeduck/inbox-token` に加え、エージェント単位の個別トークン（`sd_ag_<base64url(32B)>`）を発行・ローテーション・即時失効できます。画面では、個別トークンを『個別の鍵』、共通トークンを『共通の鍵』と呼びます。

#### セキュリティモデル
- **ハッシュのみ保存**: `<dataDir>/agent-tokens.json`（親 `0700`・ファイル `0600`、`O_EXCL` 一時ファイル + アトミック `rename`、シンボリックリンク拒否）には SHA-256 hex ダイジェストと識別用プレフィックス（先頭 10 文字 `sd_ag_xxxx`）のみを保存します。平文トークンは発行・ローテーション時の応答（`Cache-Control: no-store`）で **1 回限り** 表示され、一覧 API・ログ・`swipeduck doctor`・`localStorage` には一切保存・出力されません。
- **厳格なエージェント分離**: 個別トークンは初日から厳格分離（`strictAgentBinding: true`）で動作します。別エージェントの `askId` 取得・待機・削除、別エージェント名でのカード作成／チャット、他エージェントの添付ファイル取得はすべて `403 agent_mismatch` で拒否されます。`GET /api/inbox/asks`・`GET /api/inbox/health`・`GET /api/inbox/metrics` も認証済みエージェント分のみへ自動絞り込みされます（計測値で別エージェント名を指定すると `403 agent_mismatch`）。Streamable HTTP `/mcp` でも呼び出し元の個別トークンがそのまま内部転送されます。
- **添付ファイル**: 個別トークンで読めるのは「自分がアップロードした添付」と「オーナーが自分宛ての回答・コメント・チャットに付けた添付」だけです。`/api/inbox/attachments/:id` と、画面用の `/api/agent/attachment/:id`・`/api/comment/attachment/:id`（`?download=1` を含む）のどれを使っても同じ判定です。チャット返信の `attachmentIds` に、それ以外の ID を混ぜた場合も返信ごと `403 agent_mismatch` になります。
- **エージェント名の同一性**: 名前は大文字小文字・全角半角・合成済みと分解済みの濁点・空白の違いを無視して比べます（`Forge` と `ＦＯＲＧＥ` は同じ、`カ` と `ガ` は別）。見た目が似ているだけの別文字（キリル文字など）は別エージェントです。
- **用語辞書の出典**: `POST /api/inbox/lexicon` の `source` は、個別トークンでは自分の名前か `<自分の名前>#<番号>` だけを受け付け、それ以外は自分の名前で記録します。
- **スコープ制御**: 既定スコープは `asks`・`chat`・`lexicon`・`health` です（言い直し記録を扱う `clarify` は発行時に明示して付けます）。スコープが決めるのは「何をしてよいか」だけで、扱えるデータはどのスコープでも自分の分に限ります。全エージェントで共通なのは用語辞書（`/api/inbox/lexicon` と `/api/inbox/lexicon/sync-status`）だけです。権限不足時は `403 insufficient_scope` を返します。計測値（`/api/inbox/metrics`）は `health` スコープです。表に載っていない `/api/inbox/*` とメソッドは個別トークンには閉じています。
- **言い直し記録**: `clarify` 付きの個別トークンでも、`GET /api/inbox/clarify-events` の `events` と `total` は自分宛ての記録だけになります。ほかのエージェントの記録の ID を `PATCH /api/inbox/clarify-events/:id` に指定すると、存在しない ID と同じ `404 not_found` を返し、記録は変わりません。全エージェント分をまとめて扱う作業には、当面は共通トークンを使ってください。
- **ブラウザ専用管理 API**: トークンの一覧・発行・ローテーション・失効・削除・ポリシー変更（`/api/agent-tokens*`）はブラウザ UI の同一オリジン + `X-SwipeDeck-Token` CSRF 認証専用です。`Authorization` ヘッダ付きリクエスト（エージェントからの呼び出し）は GET を含めすべて即 `403 forbidden_auth` で拒否されます。
- **破損時 fail-closed**: `agent-tokens.json` の JSON 破損・スキーマ不正・サイズ上限超過を検出した場合や、読み取れない場合は、**個別トークンも共通トークンも受け付けません**（fail-closed）。ファイルには触らずその場に残すので、何度再起動しても止まったままです。オーナーが下の復旧コマンドを実行するまで開きません。設定画面にも、実行するコマンドが出ます。ファイルがまだ無い初回起動は、これまでどおり共通トークンで使えます。

#### 共通トークンからの無停止移行手順
1. **初期状態（`allowLegacyShared: true`）**: 既存のローカル `swipeduck mcp` やスクリプトは `~/.swipeduck/inbox-token` のまま止まらず動作します。
2. **個別トークンを発行**: 設定画面 → **接続** → **エージェントごとの接続鍵** から各エージェントのトークンを発行し（既定の有効期限は「無期限」、`30日` / `90日` / `1年` も選択可能）、1 回限り表示されるトークンを各エージェントの `Authorization: Bearer <AGENT_TOKEN>`（または `SWIPEDUCK_INBOX_TOKEN`）へ差し替えます。
3. **無停止ローテーション**: 定期更新時は一覧の **作り直す** から **今の鍵を残す時間**（既定 `24時間`、`1時間`・`すぐ止める` も選択可、API 許可値 `0 | 1 | 6 | 24 | 72 | 168`）と **新しい鍵の有効期限**（初期値は元と同じ長さを今日から数え直したもの）を選んで新鍵を発行します。猶予期間中は新旧どちらも受理され、旧鍵利用時の応答には `X-SwipeDeck-Token-Deprecated: grace` ヘッダが付きます。
   - 古い鍵は、もとの期限より長くは使えません。期限切れの鍵を作り直しても、古い鍵は止まったままです。
   - 期限と切替の猶予は、サーバーを動かしている Mac の時計で判定します。時計を過去へ戻すと、止まった鍵がその間だけまた通ります。止めたい鍵は、期限に頼らず失効させてください。
   - 使える古い鍵は 1 つだけです。猶予期間中にもう一度作り直すと、それまでの古い鍵はすぐ止まります。画面では、止まる鍵の先頭文字を示して確認します。
   - 発行や作り直しの途中で通信が切れると、済んでいても新しい鍵は受け取れません。画面の案内に従って、もう一度作り直してください。
4. **即時失効**: 漏洩時などは一覧の **止める**（2 段階確認）を実行すると、旧猶予鍵を含めて即座に `401 unauthorized` になります。
5. **共通トークンの停止**: すべてのエージェントを個別トークンへ移行したら、設定画面の **いままでの共通の鍵も使う** をオフ（または `~/.swipeduck/config.env` に `SWIPEDUCK_DISABLE_LEGACY_TOKEN=1`）にします。

#### ロックアウト時の復旧手順
ブラウザ UI はエージェント用トークンとは独立したセッション CSRF 鍵で認証されるため、全個別トークンを失効・共通トークンをオフにしてもオーナー自身の設定画面はロックアウトされません。万一 `agent-tokens.json` の破損や設定ミスで外部エージェントが接続できなくなった場合は、ローカル Mac で次のいずれかを実行して復旧できます。

```bash
# 1. CLI 復旧コマンド（推奨）。実行したあと SwipeDuck を再起動する
#    - 読めるストア: 発行済みの鍵を残したまま、共通トークンも使える設定に戻す
#    - 壊れたストア: 写しを .unreadable-<ts> に残して新しく作り直す。発行済みの鍵は戻らないので発行し直す
bun src/cli.ts token recovery --enable-legacy
bun src/cli.ts service restart
bun src/cli.ts doctor

# 2. 緊急環境変数で 1 回限り起動（該当プロセスのみ共通トークンを強制許可）
SWIPEDUCK_ALLOW_LEGACY_TOKEN=1 bun src/cli.ts start
```

`agent-tokens.json` を手で消したり動かしたりしないでください。ファイルが無い状態は初回起動と区別できず、共通トークンも使える既定の設定に戻ります。動作中に手で書き換えた場合は、上書きを防ぐため、再起動するまで発行や変更を止めます。

---

## 5. QR 接続・macOS 自動常駐・実行許可フックブリッジ

### 5.1 端末 QR 表示（`swipeduck qr`）と 30 分体験デモ共有（`swipeduck demo-share`）

スマホや Android アプリにサーバー URL を手打ちせず共有できます。URL はオリジン（`scheme://host[:port]`）だけに正規化され、パス・クエリ・トークンや `user:pass@` は常に除外・拒否されます。

```bash
# 本番用 QR（--url 省略時は SWIPEDUCK_PUBLIC_URL / Tailscale ホストを優先）
bun src/cli.ts qr
bun src/cli.ts qr --url https://my-mac.tail-example.ts.net:7443

# 同じ自宅 Wi-Fi 向けの完全分離 30 分体験デモ（Tailscale 不要・Ctrl+C または満了で自動停止）
bun src/cli.ts demo-share --port 4179 --minutes 30
```

- **本番 QR は Tailscale 専用**：設定画面「スマホを QR でつなぐ」の **自分用（本番）** タブおよび `swipeduck qr` が表示する本番 QR は、同じ Tailscale（または認証付き HTTPS プロキシ）に入っている自分の端末専用です。Mac ローカル（`127.0.0.1`）のままで Tailscale 未設定の場合は警告を表示し、`SWIPEDUCK_PUBLIC_URL` の設定を案内します。
- **体験デモ（誰でもOK）は本番と完全分離**：設定画面の **体験デモ（誰でもOK）** タブまたは `swipeduck demo-share` は、本番サーバーとは別の隔離 `Bun.serve` リスナーを `0.0.0.0` で起動します。Orca CLI・Inbox・Bearer トークン・実 `LEXICON.md`・`history.json`・`SWIPEDUCK_MEDIA_ROOTS` には一切アクセスできず、`/api/demo-share/*` 制御 API も体験デモリスナー自身では `403` で拒否されます。タイマー満了・停止ボタン・`SIGINT`／`SIGTERM` で自動終了します。

### 5.2 macOS LaunchAgent 常駐管理（`swipeduck service`）

macOS で `swipeduck start` をログイン時に自動起動・クラッシュ時自動再起動する LaunchAgent（既定ラベル `com.ximanuki.swipeduck`）を管理できます。

```bash
bun src/cli.ts service install --dry-run   # plist と出力先を確認（書き込み・launchctl 実行なし）
bun src/cli.ts service install             # ~/.swipeduck/logs (0700) と ~/Library/LaunchAgents/<label>.plist (0600) を作成し plutil 検証後に登録
bun src/cli.ts service status              # launchctl 状態・/api/health・ログファイルを確認
bun src/cli.ts service restart             # launchctl kickstart -k で再起動
bun src/cli.ts service uninstall           # bootout して plist を削除
```

- plist には `HOME` と `PATH`（Orca CLI と Bun を含む）、明示した場合の `SWIPEDUCK_DATA_DIR` を書き出し、**`config.env` や `inbox-token` の値は一切埋め込みません**（サーバー起動時に `~/.swipeduck/config.env` を読み込みます）。
- macOS 以外では systemd ユーザーサービスや Docker での常駐手順を案内して非 0 で終了します。

旧 `com.ximanuki.swipedeck` の登録は status、restart、uninstall が検出します。新旧の登録が混在する場合は二重起動を避けるため停止します。既存 plist の自動書き換えはありません。

### 5.3 実行許可フックブリッジ（`swipeduck hook`）

Claude Code の `PreToolUse` / `PermissionRequest` フックや任意の CLI コマンドを SwipeDuck カード経由で承認できます。

```bash
# ~/.claude/settings.json 用の設定 JSON スニペットを出力（トークンは出さない）
bun src/cli.ts hook snippet claude

# Claude Code フック本体（stdin からフック JSON を読み、stdout に allow / deny / ask を返す）
bun src/cli.ts hook claude --timeout 120 --on-timeout ask

# 汎用ラッパー（Codex やスクリプト用: 明示的な「許可する」のときだけ Bun.spawn で実行、それ以外は終了コード 126）
bun src/cli.ts hook exec --timeout 120 --on-timeout deny -- rm -rf ./dist
```

- **高リスク自動判定（赤い長押しカード）**：`rm -rf`、`git push --force` / `-f`、`git reset --hard`、`git clean -fd`、`sudo`、`chmod 777`、`curl|wget ... | sh|bash`、`dd`、`mkfs`、`DROP TABLE` / `DELETE FROM`、`launchctl bootout` や、`.env`・`~/.ssh`・`*.pem`・`*.key`・`/etc/**` への書き込みは自動で `reversible: false` となり、理由付きの長押し確認カードになります。
- **シークレット自動伏せ字**：`Bearer ...`・`*_TOKEN=...`・`*_KEY=...`・`*_SECRET=...`・`password=...` 等の値はカード上のコード欄へ載せる前に `<REDACTED>` へ置換されます。
- **フェイルセーフ不変条件**：サーバー未到達・認証失敗・HTTP エラー・不正レスポンス・`分からん（clarify）`・取り下げ・タイムアウト時には**決して `allow` を返さず**、`ask`（または `--on-timeout deny` 時は `deny`、`hook exec` は未実行で終了コード `126`）に倒れます。
