<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-banner-dark.png">
  <img src="assets/hero-banner-light.png" width="100%" alt="SwipeDeck のスマホ画面。AIからの質問を読み、回答を選んで確定できます。">
</picture>

# SwipeDeck

AIエージェントから届く質問を、1枚ずつ読んで答えるアプリです。スマホでは親指で選び、PCでは原文と選択肢を並べて確認できます。回答は質問を送ったエージェントに戻ります。

**[ブラウザで体験](https://swipedeck-demo.ximanuki-qota.workers.dev/)　[手元で試す](#デモを試す)　[接続する](#接続する)　[操作とテーマ](docs/THEMES.md)　[English](#english)　[開発者向け資料](docs/REFERENCE.md)**

## デモを試す

[体験デモ](https://swipedeck-demo.ximanuki-qota.workers.dev/) はPCでもスマホでも開けます。初回は通販番組がテーマのOn Airで始まります。最初のカードで「分からん」を押し、「画面を見せて」を選んで画像を頼むと、サンプル画像が届きます。「比較」で境目を動かし、A案とB案を見比べてください。

質問と返事はサンプルです。回答、メモ、辞書は開いたタブの中だけで扱います。テーマや音色の設定は端末に残ります。左上の「DEMO」から、出演者の顔と送信元のアイコンを切り替えられます。

### ローカルデモ

[Bun](https://bun.sh/) とソースコードを用意し、`package.json` のあるディレクトリで実行します。

```sh
bun install --frozen-lockfile
bun run demo
```

[デモを開く](http://127.0.0.1:4178/?theme=mist) と、左上に **DEMO** と表示されます。自分のエージェントには接続しません。ポートが使用中なら `bun run demo --port 0` を実行し、表示されたURLを開いてください。

1. **左右の動きを試す**　「DEMO」を押すと操作ガイドが開きます。中央のカードを左右に動かしてみてください。
2. **原文から選ぶ**　ガイドを閉じ、カード右上の書類アイコンを押します。原文の選択肢を押すとカードに反映されます。確定するまでは選び直せます。
3. **取り消す**　回答を確定すると、8秒のカウントダウンが始まります。「取り消す」でカードに戻ります。続けて答えたときは、送信待ちの帯を押して対象を選べます。

デモを終了するにはターミナルで `Ctrl+C` を押します。

## 接続する

```sh
bun run build
bun src/cli.ts doctor
bun src/cli.ts start
```

[自分の受信箱](http://127.0.0.1:4177/) を開きます。初期設定では汎用受信箱とMCPが有効です。Orca CLIがある環境ではOrcaの判断待ちも表示されます。

- **最初の1枚**　質問が届く前は「練習カードを開く」で受信から回答履歴まで試せます。練習結果は自分の受信箱に残ります。
- **エージェントとの接続**　[接続ガイド](docs/INTEGRATIONS.md) から使うツールを選びます。カードの内容は [質問の書き方](docs/ASKING.md) を参照してください。
- **スマホ**　PCでサーバーを起動し、[スマホ用の接続先](docs/REFERENCE.md#orca-integration-and-https-for-mobile-pwa) を設定してから「設定」の「スマホを QR でつなぐ」を開きます。[Androidアプリ](docs/REFERENCE.md#standalone-android-app-android) も利用できます。

> [!IMPORTANT]
> 実際の受信箱では、スワイプで指を離すことや矢印キーを押すことも回答操作になります。戻せない選択肢には0.65秒の長押しが必要です。確定後に「今すぐ送る」を押したときやタブを閉じたときは、残り時間を待たずに送信を試みます。送信後は取り消せません。

## 操作とテーマ

![Mist、Daily、Halo、8-Bit、Terminal の実際のカード画面](assets/theme-gallery.png)

左上のロゴから、15テーマと Standard を切り替えられます。15テーマには基本色を含む69通りの配色があります。Standard は6配色と Custom に対応し、それぞれの明暗を選べます。

「設定」の「調整」で、色、背景写真、書体、ロゴ、動き、音色をテーマごとに保存できます。背景写真は選んだブラウザ内に保存されます。

| 目的 | スマホ | PC |
| --- | --- | --- |
| カードを探す | 上部の件数をタップ | `/` で検索、上下キーで移動、`Enter` で表示 |
| 次・前のカードを読む | 確定ボタンのそばのページ切り替え | `J` と `K` |
| 原文を読む | 書類アイコン | `I` で開閉。幅1,200px以上で左右に表示 |
| 取り消す | 送信待ちの帯で「取り消す」 | `U` で直前の回答を取り消す |
| 操作を確認する | 設定の「操作ガイド」 | `?` |

[全配色と操作の詳細](docs/THEMES.md)　[操作音の設計](docs/SOUND.md)　[データと権限](SECURITY.md)

## English

SwipeDeck brings questions from agents such as Claude Code, Codex, Cursor and Orca into a shared decision queue. Review the source, inspect a diff or compare attachments before answering.

From the project root, run `bun install --frozen-lockfile` and `bun run demo`. Open the [local sample deck](http://127.0.0.1:4178/?theme=mist). Tap **DEMO** for a practice gesture or press `?` for keyboard controls. Press `J` or `K` to browse, `I` to toggle the original and `U` to undo a pending answer.

For your own inbox, run `bun run build` and `bun src/cli.ts start`. Open [SwipeDeck](http://127.0.0.1:4177/). Swipes and arrow keys can submit a choice. Irreversible choices need a 650 ms hold. Undo is available for 8 seconds unless you send immediately or leave the page. Check the recipient before repeating an answer if delivery is uncertain.

[CLI and API reference](docs/REFERENCE.md) · [Integrations](docs/INTEGRATIONS.md) · [Security](SECURITY.md) · [Release checks](docs/RELEASE.md)

## License

[MIT](LICENSE) © 2026 ximanuki. [Font and library credits](public/brand/LICENSES.txt) · [Third-party trademarks](docs/REFERENCE.md#third-party-trademarks)
