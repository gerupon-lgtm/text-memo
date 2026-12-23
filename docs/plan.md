# 実装手順

設計は design.md。部品は小さく分け、画面に依存しないものはテストを先に置く。

- [x] 1. `js/search.js` 検索・置換（正規表現、`$1`、`\n`）／`js/search-worker.js`・`js/search-client.js` 2秒で打ち切り
- [x] 2. `js/files.js` 文字コード・改行・ファイル名／`js/csv.js` CSVの読み書き
- [x] 3. `js/store.js` メモの保存・競合検出・破損退避／`js/history.js` 元に戻す
- [x] 4. `index.html`・`style.css`・`js/app.js` 画面
- [x] 5. `sw.js`・`manifest.webmanifest`・`icons/` オフライン起動
- [x] 6. 受入条件（design.md 7章）のブラウザ確認 `tests/e2e.mjs`
- [ ] 7. 実機確認（Pixel 9a／iPhone XR／Windows PC）

特に確かめる入力：0文字に一致する正規表現、変換中の日本語入力、列数がそろわないCSV、別画面での同時編集、保存容量不足。
