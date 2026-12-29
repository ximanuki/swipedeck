# SwipeDuck のリリース確認

## 公開デモのリンクを確認する

[公開デモを開く](https://swipeduck-demo.ximanuki-qota.workers.dev/?theme=onair&tour=1)と、On Airで見出しの2案が表示されます。READMEの日本語版と英語版のデモリンクが、ローカルサーバーを起動していない端末でも開けることを確認します。

## 新しいチェックアウトで試す

プロジェクト直下で次を実行します。エージェントの認証情報は不要です。

```sh
bun install --frozen-lockfile
bun run demo
```

起動したPCでターミナルに表示されたURLを開き、サンプルのカードが表示されることを確認します。実際の受信箱や外部のエージェントに接続しません。ポートが使用中のときは `bun run demo --port 0` で自動選択できます。

ソースから起動する場合、`public/dist/app.js` はビルド時に生成されます。`bun run demo` と `bun run start` にはビルドが含まれています。CLIを直接使う場合は先に `bun run build` を実行してください。

## 自動テスト

PDF ページプレビューと単体テスト（`tests/unit/pdf-render.test.ts`）には Poppler（`pdfinfo` / `pdftoppm`）が必要です。未導入の場合は先にインストールしてください。

```sh
# macOS
brew install poppler

# Debian / Ubuntu
sudo apt-get update && sudo apt-get install -y poppler-utils
```

```sh
bun run build
bun run typecheck
bun test          # bunfig.toml で tests/unit を実行（bun run test と同等）
bun run test:e2e
```

ブラウザテストは Chrome または Chromium を使います。ブラウザのパスは、単独実行では `bun tests/e2e/mobile.e2e.ts --SWIPEDUCK_CHROME=/path/to/chrome`、一括実行では `bun run test:e2e -- --SWIPEDUCK_CHROME=/path/to/chrome` のように引数で渡します。端末の `SWIPEDUCK_*` と `SWIPEDECK_*` や `ORCA_*` は引き継ぎません。テストでは一時的なループバックサーバーとサンプルデータを使います。Orca 連携のテストはテスト用の代替実装で実行します。

| 確認したい操作 | 主なテスト |
| --- | --- |
| 読み込み、再接続、受領確認、オフライン起動 | `journey.e2e.ts`、`send-outcome.e2e.ts` |
| スワイプ、長押しの中断、送信待ち、取り消し | `mobile.e2e.ts`、`designs.e2e.ts` |
| テーマ別の保存、写真、音、原文からの選択 | `appearance.e2e.ts`、`themes-v2.e2e.ts` |
| 画面の回転、キーボード操作、フォーカス | `journey.e2e.ts` |
| 連続する質問、複数選択、コメント | `sequence-comment.e2e.ts`、`multi-select.e2e.ts` |
| エージェントのアイコン、個別画像の優先、送信先の維持 | `agent-icons.e2e.ts` |
| 角の連続曲線とタップ領域 | `squircle-corners.e2e.ts` |

Android は Android SDK と JDK を用意した環境で、`android` から `./gradlew :app:testDebugUnitTest :app:assembleDebug` を実行します。デバッグビルドは端末確認用です。

## iPhoneの回帰チェック

- `bun run build` の後に `bun tests/e2e/iphone-pwa.e2e.ts` を実行します。購読先はテスト用で、Appleには接続しません。
- Safariのアドレスバーを表示した縦画面とホーム画面からの起動の両方で、Standardの日本語、4択の下端、原文・用語・複数選択を確認します。画像やフォントの読み込み後も確認してください。画像の種別と長押しを中断したときの案内に文字化けや欠けがないか確認します。用語を12件開き、開閉ボタンが画面内にあり、末尾まで上下にスクロールしても決定されないことを確認します。
- [実機の通知チェック](IPHONE.md#閉じている間も新着を知る任意)は別途行います。ロック中の着信、通知のタップ、解除後に届かないこと、選択肢と送信元が一致することを確認します。

## 端末で確認する項目

- **最初の操作**　DEMOから操作ガイドを開きます。練習欄を左右に動かしても、実際のカードや送信待ちの件数は変わりません。
- **タップとスワイプ**　原文側で選んだ項目がカードに反映されます。スワイプを途中で戻したときは同じカードに留まり、確定したときは進行方向を保ちます。
- **送信前**　鍵付きの回答で短押し、長押し途中の中断、0.65秒の長押しを順に試します。最後だけ送信待ちに入ります。連続操作のときは送信待ちの一覧から1件だけ取り消せます。
- **音と動き**　スピーカーとイヤホンで、1枚目、連続4枚目、取り消し、長押しの中断を聴き比べます。OSの「視差効果を減らす」やアプリの動きの設定も確認します。
- **復帰**　アプリの切り替えや画面の回転後も選択を確認します。ホーム画面からの起動、実際の通知や振動は端末とOSの設定に依存します。
- **通信**　オフラインの起動時には回答できるカードを表示しません。応答が途切れた場合には、受け取りの確認前に完了と表示されないことを確認します。

## 配布物

`bun run brand` でデモの実画面から [ロゴ素材](../assets/brand/)（`mark-*.svg` / `lockup-*.png`）を再生成できます。現在の SwipeDuck ヒーローバナー（`assets/hero-banner-{light,dark}.png`）は誤上書き防止のため既定では保持されます（旧レイアウトのバナーを上書き生成する場合のみ `bun scripts/brand.ts --legacy` を明示指定）。配布用のソースはコミットに含まれるファイルから作成できます。

```sh
git archive --format=zip --prefix=swipeduck/ --output=../SwipeDuck-source.zip HEAD
```

ローカルの設定、個人用URL、端末の画面写真は配布物に含めないでください。既存のサーバーを更新するときは、回答の送信待ちがなくなってから切り替えます。
