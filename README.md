# ただのメモ

https://tadamemo.sikumilab.com/

テキスト・マークダウン・CSVを、端末の中だけで自由に書き直せるメモのPWA。SIKUMI LAB。

## 動かす

ビルドは不要。ファイルを直接ダブルクリックしても動かないので、このフォルダで簡易サーバーを起動する。

    python -m http.server 8080

ブラウザで http://localhost:8080/ を開く。スマホで試すときは GitHub Pages など https の場所に置く（コピー・貼り付け・オフライン起動は https が条件）。

手元の localhost では、直した内容がすぐ見えるようオフライン用の控えを使わない。試すときは `?sw` を付けて開く。

## 確認する

    npm test                      # 計算・保存の部品
    npm i -D playwright && npx playwright install chromium
    npm run e2e                   # 画面

## 公開するとき

ファイルを変えたら `sw.js` の `VERSION` と、`index.html` の版番号（3か所）も変える。変えないと、利用者の端末に新しい版が届かない。

- 設計：`docs/design.md`　手順：`docs/plan.md`　同梱部品のライセンス：`vendor/`
