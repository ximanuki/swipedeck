# AI エージェントとつなぐ（MCP ＆ HTTP Inbox）

SWIPEDECK は Orca の Bot に加えて、MCP か HTTP を話せるエージェントなら何からでも判断カードを受け取れます。この文書は、エージェントごとの設定例と、つながったかの確かめ方をまとめたものです。

- **MCP（stdio）**：`swipedeck mcp`（`bun src/cli.ts mcp`、従来の `bun run mcp` も同じ）が stdio の MCP サーバーです。ツールは `ask_owner`・`get_answer`・`cancel_ask`・`get_lexicon` の 4 つ。リソース `swipedeck://lexicon` でオーナーの用語辞書を Markdown で読めます。
- **MCP（Streamable HTTP）**：起動中の SWIPEDECK の `http://127.0.0.1:4177/mcp` に、`Authorization: Bearer <inbox-token>` を付けてつなぎます（別プロセスは要りません）。
- **HTTP Inbox**：MCP を使わない環境（CI・Webhook・シェル）は `POST /api/inbox/asks` に直接送ります。

設定の確認と、各クライアント向けの設定例（トークンは伏せ字）は `swipedeck doctor` が表示します。トークンファイルの状態は `swipedeck token` で確かめられます（値そのものは `--print` を付けたときだけ表示）。

下の例の `/path/to/swipedeck` は、このリポジトリを置いた場所の絶対パスに置き換えてください。

## 0. 先に SWIPEDECK を起動する

```bash
cd /path/to/swipedeck
bun install
bun run start          # http://127.0.0.1:4177 。Orca が無いマシンでも Inbox だけで動く
```

初回の起動で `~/.swipedeck/inbox-token`（`0600`、256bit）ができます。MCP サーバーは同じユーザーのこのファイルを自分で読むので、各エージェントの設定にトークンを書く必要はありません。別のユーザーや別のマシンから使うときだけ、`SWIPEDECK_INBOX_TOKEN` か `SWIPEDECK_INBOX_TOKEN_FILE` を渡します。

MCP サーバーが読む環境変数：

| 変数 | 既定 | 意味 |
|---|---|---|
| `SWIPEDECK_URL` | `http://127.0.0.1:4177` | SWIPEDECK の URL（`http:`／`https:` のみ） |
| `SWIPEDECK_INBOX_TOKEN` | なし | トークンそのもの |
| `SWIPEDECK_INBOX_TOKEN_FILE` | `~/.swipedeck/inbox-token` | トークンのファイル（`SWIPEDECK_DATA_DIR` を変えた場合はその下） |
| `SWIPEDECK_AGENT_NAME` | `Agent` | カードに出す名前（`ask_owner` の `agent` を省いたとき） |

### 長く待つときの注意

`ask_owner` は既定で 300 秒（最長 3600 秒）、オーナーのスワイプを待ちます。クライアントによっては、1 回のツール呼び出しをもっと短い時間で打ち切ります。その場合は次のどちらかにしてください。

- クライアント側のツールの待ち時間を延ばす（例：Codex の `tool_timeout_sec`、Claude Code の `MCP_TOOL_TIMEOUT`）。
- `ask_owner` を `wait: false` で呼んで `askId` を受け取り、`get_answer`（`waitSeconds` 最長 300）を繰り返す。

時間切れでもカードはデッキに残ります。要らなくなったら `cancel_ask` で取り下げるか、`cancelOnTimeout: true` を付けて呼びます。

### カードに足せるもの

- **選択肢の構造化**：`detail` の文法（`起きること: … ／ Bot: … ／ あなた: … ／ 戻せない（理由）`、英語なら `Effect: … ／ Agent: … ／ You: … ／ Irreversible (reason)`）の代わりに、`effect`・`agentDoes`・`youDo`・`reversible`・`why` を項目で渡せます。`reversible: false` で `why` があるとカードが赤くなり、長押しで確定します。`why` が無いときは赤にせず、注意の印だけ付けます。
- **コード・差分**：`code: [{ label?, lang?, content }]`（最大 8 個）。`context` に書いた ``` で囲んだブロックも同じように取り出します。どちらも文字列として表示し、HTML としては解釈しません。
- **期限**：`expiresAt`（エポックミリ秒）か `timeoutSeconds`。カードに残り時間を出します（5 秒〜7 日に丸めます）。`ask_owner` を待ち時間 5 秒以上で呼ぶと、待ち終わる時刻を自動で付けます。

設定はシェルの環境変数のほかに `~/.swipedeck/config.env`（`SWIPEDECK_*` の `KEY=VALUE`）にも書けます。用語辞書の既定の置き場所は `~/.swipedeck/lexicon.md` です。以前の `~/.agents/owner-lexicon/LEXICON.md` がすでにある場合は、そちらをそのまま使います。

## 1. Claude Code

```bash
claude mcp add swipedeck -e SWIPEDECK_AGENT_NAME="Claude Code" -- bun /path/to/swipedeck/src/mcp/index.ts
claude mcp list        # swipedeck: ... - ✓ Connected
```

プロジェクトで共有するなら `.mcp.json`：

```json
{
  "mcpServers": {
    "swipedeck": {
      "command": "bun",
      "args": ["/path/to/swipedeck/src/mcp/index.ts"],
      "env": { "SWIPEDECK_AGENT_NAME": "Claude Code" }
    }
  }
}
```

長く待たせる場合は、Claude Code を起動するシェルで `MCP_TOOL_TIMEOUT`（ミリ秒）を延ばします。

## 2. OpenAI Codex CLI

```bash
codex mcp add swipedeck --env SWIPEDECK_AGENT_NAME=Codex -- bun /path/to/swipedeck/src/mcp/index.ts
codex mcp list
```

`~/.codex/config.toml` に直接書く場合：

```toml
[mcp_servers.swipedeck]
command = "bun"
args = ["/path/to/swipedeck/src/mcp/index.ts"]
env = { SWIPEDECK_AGENT_NAME = "Codex" }
# ask_owner の既定の待ち（300 秒）より長くする。既定のままだと途中で打ち切られる
tool_timeout_sec = 3700
```

## 3. Google Antigravity

エージェント画面の「…」→ MCP Servers → Manage MCP Servers → View raw config で `mcp_config.json` を開き、次を足します。

```json
{
  "mcpServers": {
    "swipedeck": {
      "command": "bun",
      "args": ["/path/to/swipedeck/src/mcp/index.ts"],
      "env": { "SWIPEDECK_AGENT_NAME": "Antigravity" }
    }
  }
}
```

保存後、同じ画面の一覧に `swipedeck` と 3 つのツールが出れば接続できています。

## 4. Cursor

`~/.cursor/mcp.json`（全プロジェクト）か、プロジェクトの `.cursor/mcp.json` に書きます。

```json
{
  "mcpServers": {
    "swipedeck": {
      "command": "bun",
      "args": ["/path/to/swipedeck/src/mcp/index.ts"],
      "env": { "SWIPEDECK_AGENT_NAME": "Cursor" }
    }
  }
}
```

Settings → MCP で `swipedeck` が緑になり、ツールが 3 つ並べば接続できています。CLI（`cursor-agent`）も同じファイルを読みます。

## 5. Meta Muse Code

```bash
muse mcp add swipedeck -e SWIPEDECK_AGENT_NAME=Muse -- bun /path/to/swipedeck/src/mcp/index.ts
muse mcp get swipedeck
```

既定ではユーザー設定に書きます。リポジトリの `.mcp.json` に書くときは `--project` を付けます。

## 6. T3 Code

Settings → Providers → MCP servers で新しいサーバーを足し、次のとおり入れます。

| 欄 | 値 |
|---|---|
| Name | `swipedeck` |
| Command | `bun` |
| Arguments | `/path/to/swipedeck/src/mcp/index.ts` |
| Environment | `SWIPEDECK_AGENT_NAME=T3 Code` |

保存後、同じ画面でツールが 3 つ見えれば接続できています。

## 7. OpenCode

```bash
opencode mcp add swipedeck --global --env SWIPEDECK_AGENT_NAME=OpenCode -- bun /path/to/swipedeck/src/mcp/index.ts
opencode mcp list
```

設定ファイル（`opencode.json`）に直接書く場合：

```json
{
  "mcp": {
    "swipedeck": {
      "type": "local",
      "command": ["bun", "/path/to/swipedeck/src/mcp/index.ts"],
      "environment": { "SWIPEDECK_AGENT_NAME": "OpenCode" },
      "enabled": true
    }
  }
}
```

## 8. OpenClaw

```bash
openclaw mcp add swipedeck --command bun --arg /path/to/swipedeck/src/mcp/index.ts --env SWIPEDECK_AGENT_NAME=OpenClaw
openclaw mcp probe     # swipedeck のツール 3 つが出る
```

`openclaw mcp add` は保存の前にサーバーへ接続して確かめます（SWIPEDECK 本体が止まっていても MCP サーバーの起動とツール一覧までは成功します）。

## 9. Nous Research Hermes

```bash
hermes mcp add swipedeck --command bun --env SWIPEDECK_AGENT_NAME=Hermes --args /path/to/swipedeck/src/mcp/index.ts
hermes mcp test swipedeck
```

`--args` は最後に置きます（後ろの引数はすべてサーバーへの引数として扱われます）。

## 10. MCP サーバー単体で確かめる

どのクライアントにも入れる前に、手で JSON-RPC を流して確かめられます。stdout には JSON-RPC の行だけが出ます（ログは stderr）。

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | bun /path/to/swipedeck/src/mcp/index.ts
```

`ask_owner` の結果は、読める要約（`content[0].text`）と構造化した値（`structuredContent`）の両方で返ります。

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

`status` は `answered`（選んだ）／`clarify`（分からん：言い換えて出し直す）／`comment`（選ばずにコメント）／`cancelled`（取り下げ）／`pending`（まだ・時間切れ）のどれかです。

## 11. HTTP Inbox（curl）

トークンを読み、空でないことを先に確かめます。

```bash
TOKEN="$(cat ~/.swipedeck/inbox-token)"
[ -n "$TOKEN" ] && echo "token set"
BASE=http://127.0.0.1:4177
```

カードを積む：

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
    "question": "今日出しますか？",
    "options": [
      { "label": "今日出す", "detail": "起きること: 本番に公開される ／ 戻せない（利用者に配られる）" },
      { "label": "明日にする", "detail": "起きること: RC のまま置く ／ 戻せる" }
    ],
    "recommended": 1,
    "links": [{ "title": "CI", "url": "https://ci.example.com/run/42" }],
    "session": "release v1.4"
  }'
# -> 201 {"ok":true,"id":"<askId>","cardId":"inbox:<askId>","itemNumber":1,"ask":{...},"warnings":[]}
```

答えを待つ（決まった瞬間に返る。1 回の上限は 120 秒なので、`pending` が返ったら繰り返す）：

```bash
curl -sS "$BASE/api/inbox/asks/<askId>/wait?timeoutMs=60000" -H "Authorization: Bearer $TOKEN"
# -> {"ok":true,"status":"answered","ask":{"resolution":{"answers":[...],"note":null,...}}}
```

1 件を読む・一覧を読む：

```bash
curl -sS "$BASE/api/inbox/asks/<askId>" -H "Authorization: Bearer $TOKEN"
curl -sS "$BASE/api/inbox/asks?status=all" -H "Authorization: Bearer $TOKEN"
```

取り下げる（タイムアウトで諦めたカードをデッキに残さない）：

```bash
curl -sS -X DELETE "$BASE/api/inbox/asks/<askId>" -H "Authorization: Bearer $TOKEN"
# -> {"ok":true,"ask":{"status":"cancelled",...}}
```

### 送れる欄

| 欄 | 型 | 意味 |
|---|---|---|
| `title` | 文字列（必須・200 字まで） | カードの見出し |
| `agent` | 文字列 | 表示名（既定 `SWIPEDECK_AGENT_NAME` か `Agent`）。使えない文字は除く |
| `decide`・`stopped`・`reassurance` | 文字列 | 決めること・止まっているもの・安心材料（1 行） |
| `terms` | `[{ word, note }]`（12 個まで） | 用語の注 |
| `context` | 文字列 | 原文（タップで開く層 3） |
| `question`・`options`・`recommended` | 文字列・`[{ label, detail? }]`・番号 | 問いが 1 つのとき |
| `questions` | `[{ prompt, options?, recommended? }]`（8 個まで） | 問いが複数のとき（一度にまとめて答える） |
| `media` | `[{ path, name? }]` | 手元のファイル（絶対パス）。メディアの許可フォルダ内の画像・動画・音声・PDF だけ載る |
| `links` | `[{ kind?, title?, url }]` | `http(s)` のリンク（ほかは捨てる） |
| `session` | 文字列 | カードに出すセッション名 |
| `doneMeans` | 文字列 | 完了の定義 |

`id`・`cardId`・`itemNumber` はサーバーが決めます。送ると `400` です。載せられなかったメディアやリンクは `warnings` に番号だけ出ます（理由は出しません。ファイルがあるかどうかを外から調べる手段にしないためです）。

エラーは `{ ok: false, code, error }` です。`401 unauthorized`（トークン違い）、`403 bad_host`／`bad_origin`、`400`（欄の誤り）、`404`（ない id）、`429 inbox_full`（未回答が 200 件）。
