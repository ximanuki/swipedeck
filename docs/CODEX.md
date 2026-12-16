# CodexでSwipeDeckの返事を受け取る

**カードを送ったら、返事を読み取るまでIDを残します。** 通常のMCPやHTTP Inboxでは、回答が保存されても、待機を終えたCodexの会話は自動では再開しません。送信元を `Codex` にしたり、`session` に会話名を入れたりしても同じです。

たとえば、試写を送って別のカットを編集中に「字幕を直して」とコメントが届くと、そのカードは未回答一覧から消えます。新しい試写だけを開くと、前の指摘を見落とします。**作業を再開したとき、次の版を送る前、完了を伝える前**の3か所で、前の版のIDも確認してください。

[Codexの接続設定](INTEGRATIONS.md#6-openai-codex) · [専用の会話を作って再開を試す](CODEX-DESK.md)

## 作業先の AGENTS.md に貼る例

```md
### SwipeDeckで質問したとき

- 案件と版ごとにカードのIDを控え、未確認のIDを次の作業にも引き継ぐ。
- 回答が必要なら同じIDで待機する。pending や通信の中断は承認として扱わない。
- 作業の再開時、新しい版の送信前、完了報告前には、それまでに送った未確認のカードをすべて読み直す。
- コメント、補足、聞き返し、添付も確認する。どの版への回答かを照合し、対応した内容を記録する。
- 確認に失敗したら未確認のまま残す。承認が必要な操作は回答を確認できるまで進めない。
```

## MCPで待つ場合

以下はツール名と引数の例です。`<askId>` には最初の呼び出しで取得した値を入れます。

```js
ask_owner({
  agent: "Codex",
  session: "intro-review",
  title: "冒頭の字幕を確認してください",
  question: "この字幕で進めますか？",
  options: [
    { label: "このまま進める", detail: "この字幕のまま書き出します" },
    { label: "修正する", detail: "直す箇所を聞いて、書き出しは止めておきます" }
  ],
  idempotencyKey: "intro-review-v1",
  wait: false
})
get_answer({ askId: "<askId>", waitSeconds: 45 })
```

`pending` なら同じ `askId` で再度待てます。並行して別の作業をする場合は、戻ったときに `get_answer({ askId: "<askId>", waitSeconds: 0 })` で確認します。呼び出しを一度終えると、その後に届いた返事は前の結果に追記されません。

IDを見失ったら `list_asks({ agent: "Codex", session: "intro-review", status: "all" })` で探します。名前は部分一致で、件数にも上限があります。タイトルと対象の版を確かめてから、該当IDを `get_answer` で読み直します。長いコメントは一覧の `answerSummary` では省略されることがあります。

| 返ってきた状態 | 確認する内容 |
| --- | --- |
| `pending` | 未回答。IDを保持して再照会する。 |
| `answered` | `answers` と `note` を読む。設問ごとの自由回答や複数選択も含まれる。 |
| `comment` | `comment.text`、`comment.chips`、添付を確認する。選択肢の決定とは区別する。 |
| `clarify` | `clarify` の理由や用語を読み、説明や画像を添えて聞き直す。 |
| `cancelled` | 取り下げ。承認は得られていない。 |

同じカードを通信エラーで再送するときは同じ `idempotencyKey` を使い、修正版への新しい問いには別のキーを使います。同じ返事を二度反映しないよう、処理したIDと `answeredAt` を案件の記録に残します。

## HTTP Inboxから使う場合

[接続ガイド](INTEGRATIONS.md)の認証方法を使います。トークンはログやリポジトリに残さないでください。

| 操作 | リクエストと読み取り先 |
| --- | --- |
| 送信 | `POST /api/inbox/asks` の応答の `id` を保存 |
| 待機 | `GET /api/inbox/asks/{id}/wait?timeoutMs=60000` |
| 再確認 | `GET /api/inbox/asks/{id}` で `ask.status` と `ask.resolution` を確認 |
| 一覧から復元 | `GET /api/inbox/asks?status=all&agent=Codex&session=intro-review` |

HTTPの一覧は `status` を省略すると未回答だけを返します。MCPの `list_asks` は既定で `all` です。復元時はどちらも `all` を明示すると、コメント済みのカードを見落としにくくなります。

カードへのコメントと、エージェント宛ての[チャット](AGENT-MESSAGES.md)は別の経路です。カードの返事は質問のIDで照会してください。

## 届いたことを確かめる

1. 試しに1枚送り、IDを記録してから一度だけ照会します。`pending` を確認したら待機を止めます。
2. スマホで選択肢を選ばず、短いコメントを返します。
3. 同じIDを再照会し、`comment` とコメント本文が返ることを確認します。

通常の受信箱での `sent: true` は、Codexが内容を読んだ証明にはなりません。専用の `codex:desk` には保存・受領・再開を個別に確かめる機能があります。対象はそのコマンドで作った専用会話の1問です。
