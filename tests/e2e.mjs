// 受入条件（docs/design.md 7章）のブラウザ確認。npm i -D playwright の後に npm run e2e
// CHROME に実行ファイルの場所を渡すと、そのブラウザを使う
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import assert from "node:assert/strict";

const root = new URL("..", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  try {
    const data = await readFile(join(root, path === "/" ? "index.html" : path));
    res.writeHead(200, { "content-type": types[extname(path)] ?? "text/html" }).end(data);
  } catch { res.writeHead(404).end(); }
}).listen(0);
const base = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: process.env.CHROME });
await mkdir(root + "shots", { recursive: true });

const mobile = { viewport: { width: 412, height: 860 }, hasTouch: true, isMobile: true, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] };
async function open(options = mobile, url = base) {
  const context = await browser.newContext(options);
  // 端末のファイル選択画面は自動操作できないので、別ファイルとして保存する経路で確かめる
  await context.addInitScript(() => { delete window.showOpenFilePicker; delete window.showSaveFilePicker; });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url);
  return { context, page, errors };
}
const body = (page) => page.locator("#body");
const saved = (page) => page.waitForFunction(() => document.getElementById("status").textContent === "保存済み");
const load = (page, name, data) => page.setInputFiles("#file", { name, mimeType: "text/plain", buffer: Buffer.from(data) });
async function download(page) {
  await page.click("#menu-open");
  const [d] = await Promise.all([page.waitForEvent("download"), page.click("#save-as")]);
  return { name: d.suggestedFilename(), data: await readFile(await d.path()) };
}
let failed = 0;
async function check(name, fn, options) {
  const env = await open(options);
  try {
    await fn(env.page, env);
    assert.deepEqual(env.errors, []);
    console.log("ok   ", name);
  } catch (e) {
    failed++;
    await env.page.screenshot({ path: `${root}shots/fail-${failed}.png` });
    console.log("FAIL ", name, "\n", e.message);
  }
  await env.context.close();
}

await check("1 入力途中で閉じても残る（0.3秒待たない）", async (page, { context }) => {
  await body(page).fill("書きかけ\n2行目");
  await page.close({ runBeforeUnload: true });
  const again = await context.newPage();
  await again.goto(base);
  assert.equal(await body(again).inputValue(), "書きかけ\n2行目");
});

await check("2 通信なしで起動・編集・保存・検索", async (page, { context }) => {
  await page.goto(base + "?sw");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await body(page).fill("aaa");
  await page.click("#search-open");
  await page.fill("#find", "a");
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("3件"));
  await saved(page);
  await page.reload();
  assert.equal(await body(page).inputValue(), "aaa");
});

await check("3 正規表現の置換と、1回で元に戻す", async (page) => {
  for (const [text, find, rep, want] of [
    ["a\n\nb\n\n\nc", "^\\n", "", "a\nb\nc"],
    ["2026-12-24", "(\\d{4})-(\\d{2})-(\\d{2})", "$1/$2/$3", "2026/12/24"],
    ["a\n\nb", "^(?=.)", "- ", "- a\n\n- b"],
  ]) {
    await body(page).fill(text);
    if (await page.locator("#search").isHidden()) { await page.click("#search-open"); await page.click("#regex"); }
    await page.fill("#find", find);
    await page.fill("#replace", rep);
    await page.waitForFunction(() => /[1-9]件/.test(document.getElementById("count").textContent));
    await page.click("#replace-all");
    await page.waitForFunction((w) => document.getElementById("body").value === w, want);
    await page.click("#undo");
    assert.equal(await body(page).inputValue(), text);
  }
  await page.fill("#find", "(");
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("誤り"));
});

await check("3b 1件ずつ置換・一覧から移動", async (page) => {
  await body(page).fill("猫\n" + "行\n".repeat(200) + "猫と猫");
  await body(page).evaluate((b) => { b.setSelectionRange(0, 0); b.scrollTop = 0; });
  await page.click("#search-open");
  await page.fill("#find", "猫");
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("3件"));
  await page.fill("#replace", "猫猫");
  await page.click("#next");
  await page.click("#replace-one");
  await page.waitForFunction(() => document.getElementById("count").textContent === "2 / 4件" || document.getElementById("count").textContent === "3 / 4件" || document.getElementById("count").textContent === "4 / 4件");
  await page.click("#hits-toggle");
  await page.locator("#hits button").last().click();
  assert.ok((await body(page).evaluate((b) => b.scrollTop)) > 1000);
  const wide = await page.evaluate(() => [...document.querySelectorAll("#search button, #search input")].filter((n) => n.offsetParent && n.getBoundingClientRect().right > innerWidth).length);
  assert.equal(wide, 0, "検索欄が画面からはみ出さない");
  await page.screenshot({ path: root + "shots/search.png" });
});

await check("4 終わらない正規表現を打ち切る", async (page) => {
  await body(page).fill("a".repeat(40) + "!");
  await page.click("#search-open");
  await page.click("#regex");
  await page.fill("#find", "(a+)+$");
  await page.waitForTimeout(600);
  await body(page).press("End"); // 計算中も画面が動く
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("中止"), null, { timeout: 5000 });
  await page.fill("#find", "!");
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("1件"));
});

await check("5・6 CSV：文字コード、表、往復、セルの修正", async (page) => {
  const sjis = Buffer.concat([Buffer.from([0x93, 0xfa, 0x96, 0x7b]), Buffer.from(',"a,b","c\r\nd","e""f"\r\n1,2,3,4\r\n')]);
  await load(page, "売上.csv", sjis);
  await page.waitForSelector("#csv-view td");
  assert.deepEqual(await page.locator("#csv-view td").allTextContents(), ["日本", "a,b", "c\nd", 'e"f', "1", "2", "3", "4"]);
  let file = await download(page);
  assert.equal(file.name, "売上.csv");
  assert.deepEqual(file.data, sjis); // 元の文字コードと改行のまま
  await page.locator("#csv-view td").nth(4).click();
  await page.keyboard.type("0,");
  await page.keyboard.press("Enter");
  file = await download(page);
  assert.ok(file.data.toString("utf8").endsWith('"10,",2,3,4\r\n'));
  await page.click("#undo");
  assert.equal(await page.locator("#csv-view td").nth(4).textContent(), "1");
  await page.click("#search-open");
  await page.fill("#find", ",");
  await page.fill("#replace", '","');
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("1件"));
  await page.click("#replace-all");
  await page.waitForFunction(() => document.querySelectorAll("#csv-view td")[1].textContent === 'a","b');
  assert.equal(await page.locator("#csv-view td").count(), 8);
  await page.screenshot({ path: root + "shots/csv.png" });
});

await check("5b セル編集の途中で閉じても残る", async (page, { context }) => {
  await load(page, "a.csv", "x,y\n1,2\n");
  await page.locator("#csv-view td").nth(3).click();
  await page.keyboard.type("9");
  await page.close({ runBeforeUnload: true });
  const again = await context.newPage();
  await again.goto(base);
  assert.equal(await again.locator("#csv-view td").nth(3).textContent(), "29");
});

await check("マークダウン：切り替えと無害化", async (page) => {
  await load(page, "メモ.md", "# 見出し\n\n- [x] 済み\n- **太字**\n\n|列|値|\n|-|-|\n|a|1|\n\n> 引用\n\n<img src=x onerror=\"window.hit=1\"><script>window.hit=1</script><a href=\"javascript:hit=1\">x</a>\n");
  assert.equal(await page.locator("#mode").textContent(), "表示");
  await page.evaluate(() => {});
  await body(page).evaluate((b) => { b.value = b.value.replace(/<img.*\n/, '<b onclick="hit=1">安全</b><script>window.hit=1</script><a href="javascript:hit=1">x</a>\n'); b.dispatchEvent(new Event("input")); });
  await page.click("#mode");
  assert.equal(await page.locator("#md-view h1").textContent(), "見出し");
  assert.equal(await page.locator("#md-view script, #md-view [onclick], #md-view a[href^=javascript]").count(), 0);
  assert.equal(await page.evaluate(() => window.hit), undefined);
  await page.screenshot({ path: root + "shots/md.png" });
  await page.click("#mode");
  assert.ok((await body(page).inputValue()).startsWith("# 見出し"));
});

await check("選択・コピー・貼り付け・文字サイズ", async (page) => {
  await body(page).fill("abc");
  await page.click("#select-all");
  await page.click("#copy");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("コピーしました"));
  await body(page).press("End");
  await page.click("#paste");
  await page.waitForFunction(() => document.getElementById("body").value === "abcabc");
  await page.click("#undo");
  assert.equal(await body(page).inputValue(), "abc");
  await page.click("#larger");
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, d) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 200 - d, y: 300, id: 0 }, { x: 200 + d, y: 300, id: 1 }] });
  await touch("touchStart", 50);
  for (const d of [60, 70, 80, 90]) await touch("touchMove", d);
  await touch("touchEnd");
  const size = await body(page).evaluate((b) => parseFloat(getComputedStyle(b).fontSize));
  assert.ok(size > 30, `文字サイズ ${size}`);
  await page.reload();
  assert.equal(await body(page).evaluate((b) => parseFloat(getComputedStyle(b).fontSize)), size);
});

await check("一覧・再編集・削除の取り消し", async (page) => {
  await body(page).fill("1つ目");
  await page.click("#list-open");
  await page.click("#new");
  await body(page).fill("2つ目");
  await saved(page);
  await page.click("#list-open");
  await page.screenshot({ path: root + "shots/list.png" });
  assert.equal(await page.locator("#memos li").count(), 2);
  await page.locator("#memos .icon").last().click();
  assert.equal(await page.locator("#memos li").count(), 1);
  await page.click("#toast button");
  await page.locator("#memos .open", { hasText: "1つ目" }).click();
  assert.equal(await body(page).inputValue(), "1つ目");
});

await check("編集画面から新しいメモを作る", async (page) => {
  await body(page).fill("書きかけ");
  await page.click("#search-open");
  await page.click("#new-here"); // 0.3秒の自動保存を待たずに押す
  assert.equal(await body(page).inputValue(), "");
  assert.ok(await page.locator("#search").isHidden());
  assert.equal(await page.evaluate(() => document.activeElement.id), "body"); // すぐ書き始められる
  await page.click("#new-here"); // 空のまま続けて押しても、空のメモは増えない
  await page.keyboard.type("2つ目");
  await saved(page);
  await page.click("#list-open");
  assert.deepEqual((await page.locator("#memos strong").allTextContents()).sort(), ["2つ目", "書きかけ"].sort());
});

await check("編集画面の「＋」：表と整理の途中でも内容を失わない", async (page) => {
  await load(page, "a.csv", "x,y\n1,2\n");
  await page.locator("#csv-view td").nth(3).click();
  await page.keyboard.type("9");
  await page.click("#new-here");
  assert.ok(await body(page).isVisible());
  await page.keyboard.type("あ");
  await page.click("#arrange");
  await page.click("#new-here");
  assert.ok(await page.locator("#tools").isVisible());
  assert.equal(await body(page).evaluate((b) => b.inputMode), "");
  await page.click("#list-open");
  await page.locator("#memos .open", { hasText: "CSV" }).click();
  assert.equal(await page.locator("#csv-view td").nth(3).textContent(), "29");
});

await check("別の画面で同じメモを変更", async (page, { context }) => {
  await body(page).fill("元");
  await saved(page);
  const other = await context.newPage();
  await other.goto(base);
  await other.locator("#body").fill("別画面");
  await saved(other);
  await page.waitForFunction(() => document.getElementById("body").value === "別画面"); // 未変更なら追従
  await page.evaluate(() => { const b = document.getElementById("body"); b.value = "こちら"; b.dispatchEvent(new Event("input")); });
  await other.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith("textmemo:memo:")); const m = JSON.parse(localStorage[k]); localStorage[k] = JSON.stringify({ ...m, body: "割り込み", rev: "z" }); });
  await page.click("#ask button >> nth=0");
  await page.waitForFunction(() => Object.keys(localStorage).filter((k) => k.startsWith("textmemo:memo:")).length === 2);
  assert.equal(await body(page).inputValue(), "こちら");
});

await check("容量不足でも内容は画面に残る", async (page) => {
  await body(page).fill("大".repeat(6_000_000));
  await page.waitForSelector("#alert:not([hidden])");
  await page.screenshot({ path: root + "shots/quota.png" });
  await body(page).fill("小さく");
  await page.waitForSelector("#alert", { state: "hidden" });
});

await check("大きめのデータの速さ", async (page) => {
  const rows = Array.from({ length: 5000 }, (_, i) => `${i},名前${i},東京都,1000`).join("\n");
  let t = Date.now();
  await load(page, "big.csv", rows);
  await page.waitForSelector("#csv-view td");
  console.log("      5,000行のCSVを開く", Date.now() - t, "ms");
  await page.click("#mode");
  await body(page).press("Control+End");
  t = Date.now();
  await page.keyboard.type("0123456789");
  console.log("      本文", rows.length, "文字で10文字入力", Date.now() - t, "ms");
});

await check("整理：タップした行を子ごと動かす", async (page) => {
  await body(page).fill("買い物\n  牛乳\n掃除\n洗濯\n");
  await page.click("#arrange");
  assert.ok(await page.locator("#tools").isHidden());
  assert.equal(await body(page).evaluate((b) => b.inputMode), "none");
  await page.touchscreen.tap(60, (await body(page).boundingBox()).y + 14 + 15); // 1行目
  await page.waitForFunction(() => document.querySelector("#backdrop mark.block")?.textContent === "買い物\n  牛乳");
  assert.ok(await page.locator("#move-up").isDisabled());
  await page.click("#move-down");
  assert.equal(await body(page).inputValue(), "掃除\n買い物\n  牛乳\n洗濯\n");
  await page.screenshot({ path: root + "shots/arrange.png" });
  await page.click("#indent");
  assert.equal(await body(page).inputValue(), "掃除\n  買い物\n    牛乳\n洗濯\n");
  await page.click("#outdent");
  await page.click("#arrange-undo");
  await page.click("#arrange-undo");
  await page.click("#arrange-undo");
  assert.equal(await body(page).inputValue(), "買い物\n  牛乳\n掃除\n洗濯\n");
  await page.click("#arrange-done");
  assert.equal(await page.locator("#backdrop mark").count(), 0);
  assert.equal(await body(page).evaluate((b) => b.inputMode), "");
  await body(page).press("Alt+ArrowDown");
  assert.equal(await body(page).inputValue(), "掃除\n買い物\n  牛乳\n洗濯\n");
  await page.click("#arrange");
  await page.click("#list-open");
  await page.click("#new");
  assert.ok(await page.locator("#arrange-tools").isHidden());
});

await check("整理：長い文章でも画面が飛ばない", async (page) => {
  await body(page).fill(Array.from({ length: 3000 }, (_, i) => `${i}行目の文章`).join("\n"));
  await page.click("#arrange");
  await body(page).evaluate((b) => (b.scrollTop = 40000));
  await page.touchscreen.tap(60, 300);
  await page.waitForTimeout(200);
  const y = () => body(page).evaluate((b) => b.scrollTop);
  assert.ok(Math.abs((await y()) - 40000) < 60, String(await y()));
  const t = Date.now();
  for (let i = 0; i < 10; i++) await page.click("#move-down");
  console.log("      3,000行で10回移動", Date.now() - t, "ms");
  assert.ok(Math.abs((await y()) - 40000) < 700, String(await y()));
});

await check("変更の一覧：途中の変更だけ取り消す", async (page) => {
  const type = (from, to) => body(page).evaluate((b, [f, t]) => { b.setRangeText(t, b.value.indexOf(f), b.value.indexOf(f) + f.length, "end"); b.dispatchEvent(new Event("input")); }, [from, to]);
  const openList = async () => { await page.click("#menu-open"); await page.click("#changes-open"); };
  await openList();
  assert.ok((await page.locator("#changes-note").textContent()).includes("まだありません"));
  await page.click("#changes-close");
  await body(page).fill("赤い花\n青い空\n白い雲\n");
  for (const [f, t] of [["赤い花", "花"], ["青い", "夜の"], ["白い雲", "白い雲と鳥"]]) { await page.waitForTimeout(750); await type(f, t); }
  await openList();
  assert.equal(await page.locator("#changes-list li").count(), 4);
  await page.screenshot({ path: root + "shots/changes.png" });
  await page.locator("#changes-list li").nth(2).locator("button").click(); // 3つ前
  assert.equal(await body(page).inputValue(), "赤い花\n夜の空\n白い雲と鳥\n");
  await openList();
  assert.equal(await page.locator("#changes-list li").nth(3).locator("button").textContent(), "取り消し済み");
  await page.click("#changes-close");
  await page.click("#undo");
  assert.equal(await body(page).inputValue(), "花\n夜の空\n白い雲と鳥\n");
  await page.waitForTimeout(750);
  await type("夜の空", "海"); // 同じ場所を書き直す
  await openList();
  await page.locator("#changes-list li").nth(2).locator("button").click();
  await page.click("#ask button >> nth=0");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("コピーしました"));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "青い");
  assert.equal(await body(page).inputValue(), "花\n海\n白い雲と鳥\n");
});

await check("変更の一覧：日本語の変換は1件・CSVのセルも取り消せる", async (page) => {
  const cdp = await page.context().newCDPSession(page);
  await body(page).focus();
  for (const text of ["か", "かい", "かいぎ", "会議"]) { await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }); await page.waitForTimeout(800); }
  await cdp.send("Input.insertText", { text: "会議" });
  assert.equal(await body(page).inputValue(), "会議");
  await page.click("#undo");
  assert.equal(await body(page).inputValue(), "");
  await load(page, "a.csv", "a,b\n1,2\n");
  for (const [n, v] of [[2, "5"], [3, "7"]]) { await page.locator("#csv-view td").nth(n).click(); await page.keyboard.type(v); await page.keyboard.press("Escape").catch(() => {}); await page.locator("#csv-view td").nth(n).click(); await page.keyboard.type(v); await page.keyboard.press("Enter"); }
  await page.click("#menu-open");
  await page.click("#changes-open");
  await page.locator("#changes-list li").nth(1).locator("button").click();
  assert.deepEqual(await page.locator("#csv-view td").allTextContents(), ["a", "b", "1", "27"]);
});

await check("下のボタンが横にはみ出さない", async (page) => {
  for (const width of [320, 360, 375, 412, 600, 800, 915, 1100]) {
    await page.setViewportSize({ width, height: 700 });
    for (const type of ["txt", "md", "csv", "code"]) {
      await page.evaluate((t) => { const s = document.getElementById("type"); s.value = t; s.dispatchEvent(new Event("change")); }, type);
      const measure = (arranging) => page.evaluate((arranging) => {
        const bar = document.getElementById(arranging ? "arrange-tools" : "tools");
        const cut = [...bar.children].filter((b) => !b.hidden && (b.scrollWidth > b.clientWidth || b.getBoundingClientRect().right > innerWidth)).map((b) => b.textContent);
        return bar.scrollWidth > bar.clientWidth ? ["横スクロール", ...cut] : cut;
      }, arranging);
      assert.deepEqual(await measure(false), [], `${width}px ${type}`);
      if (await page.locator("#arrange").isHidden()) {
        await page.click("#mode");
        assert.deepEqual(await measure(false), [], `${width}px ${type} 切り替え後`);
        if (width === 375) await page.locator("#tools").screenshot({ path: `${root}shots/tools-375-${type}-text.png` });
      }
      await page.click("#arrange");
      assert.deepEqual(await measure(true), [], `${width}px 整理`);
      if (width === 375) await page.locator("#arrange-tools").screenshot({ path: `${root}shots/tools-375-arrange.png` });
      await page.click("#arrange-done");
      if (width === 375 || width === 320) await page.locator("#tools").screenshot({ path: `${root}shots/tools-${width}-${type}.png` });
    }
  }
});

const SAMPLE = `// 合計を求める
function total(items, { tax = 0.1 } = {}) {
  let sum = 0;
  for (const item of items) {
    if (item.price > 0 && !item.free) {
      sum += item.price * (item.count ?? 1);
    } else {
      console.log("対象外", item.name, "(無料)");
    }
  }
  return Math.round(sum * (1 + tax));
}
`;
const pairText = (page) => page.locator("#pair span").textContent();
/** 表示中のコードの、その文字の上をタップする */
async function tapCode(page, needle, offset = 0) {
  const box = await page.evaluate(([n, o]) => {
    const text = [...document.querySelectorAll("#code-view .ln")];
    for (const line of text) {
      const at = line.textContent.indexOf(n);
      if (at < 0) continue;
      line.scrollIntoView({ block: "nearest" });
      let left = at + o;
      const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let node = w.nextNode();
      while (left >= node.length) { left -= node.length; node = w.nextNode(); }
      const r = document.createRange();
      r.setStart(node, left);
      r.setEnd(node, left + 1);
      const b = r.getBoundingClientRect();
      return [b.x + b.width / 3, b.y + b.height / 2];
    }
  }, [needle, offset]);
  await page.touchscreen.tap(...box);
}

await check("マークダウン：幅と文字サイズに追従し、表が詰まらない", async (page) => {
  await load(page, "表.md", "文章".repeat(200) + "\n\n|顧問先|対応|備考|予定|\n|-|-|-|-|\n|架空クリニック|" + "資料の確認と聞き取り。".repeat(3) + "|" + "紙で届くため読み取りが必要。".repeat(3) + "|1月15日 10時|\n");
  await page.click("#mode");
  const measure = async (width, size) => {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((s) => document.documentElement.style.setProperty("--size", s + "px"), size);
    return page.evaluate(() => {
      const view = document.getElementById("md-view");
      const table = view.querySelector("table");
      const cells = [...view.querySelectorAll("td")];
      return { p: view.querySelector("p").offsetWidth, table: table.offsetWidth, long: cells[1].offsetWidth, short: cells[0].offsetHeight < parseFloat(getComputedStyle(cells[0]).fontSize) * 3.5 || cells[0].getClientRects().length && getComputedStyle(cells[0]).whiteSpace === "nowrap", overflow: view.scrollWidth > view.clientWidth };
    });
  };
  const [phone, small, wide, big] = [await measure(412, 18), await measure(1100, 18), await measure(1900, 18), await measure(1900, 28)];
  for (const m of [phone, small, wide, big]) assert.ok(!m.overflow && m.short && m.long >= 200, JSON.stringify(m));
  assert.ok(small.p < wide.p && wide.p < big.p, "文章の幅が広がる");
  assert.ok(wide.table > wide.p, "表は文章より広く使う");
});

await check("コード：色分け・行番号・カッコの対応", async (page) => {
  await load(page, "total.js", SAMPLE);
  await page.waitForSelector("#code-view .ln");
  assert.equal(await page.locator("#code-view").evaluate((n) => n.textContent), SAMPLE);
  assert.ok((await page.locator("#code-view .hljs-keyword").count()) >= 5);
  assert.match(await pairText(page), /タグの中をタップ/);
  await tapCode(page, "sum += item");
  assert.equal(await pairText(page), "{ 5行 〜 } 7行");
  assert.equal(await page.locator("#code-view .ln.in").count(), 3);
  await page.screenshot({ path: root + "shots/code.png" });
  await page.click("#pair-outer");
  assert.equal(await pairText(page), "{ 4行 〜 } 10行");
  await tapCode(page, "(無料)", 1);
  assert.equal(await pairText(page), "( 〜 )　8行"); // 文字列の中のカッコは数えず、console.log( ) を示す
  await page.click("#select-all");
  await page.click("#copy");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("コピーしました"));
  assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r/g, ""), SAMPLE); // 行番号は入らない
  await page.evaluate(() => { const l = document.querySelectorAll("#code-view .ln"); getSelection().setBaseAndExtent(l[2].firstChild, 2, l[4], 1); });
  await page.click("#copy");
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) === "let sum = 0;\n  for (const item of items) {\n    ");
  await page.evaluate(() => getSelection().removeAllRanges());
  await page.click("#search-open"); // 表示のまま検索できる
  await page.fill("#find", "item.price");
  await page.waitForFunction(() => document.getElementById("count").textContent.includes("2件"));
  await page.click("#next");
  assert.ok(await page.locator("#code-view").isVisible());
  await page.click("#search-close");
});

await check("コード：HTMLのタグと、種類ごとの選び直し", async (page) => {
  await load(page, "p.html", '<main>\n  <ul>\n    <li>りんご\n    <li>みかん</li>\n  </ul>\n  <button onclick="go()">送る</button>\n  <script>\n    list.forEach((item) => {\n      show(item, [1, 2]);\n    });\n  </script>\n</main>\n');
  assert.equal(await pairText(page), "閉じていない <li>　3行");
  assert.equal(await page.locator("#code-view .bad").allTextContents().then((x) => x.join("")), "<li");
  assert.equal(await page.locator("#code-view .ln.warn").count(), 1);
  await page.screenshot({ path: root + "shots/html-bad.png" });
  await tapCode(page, "みかん");
  assert.equal(await pairText(page), "<li> 〜 </li>　4行");
  await tapCode(page, "1, 2");
  assert.deepEqual(await page.locator("#pair-kinds button").allTextContents(), ["[ ]", "( )", "{ }", "<script>"]);
  await page.locator("#pair-kinds button", { hasText: "{ }" }).click();
  assert.equal(await pairText(page), "{ 8行 〜 } 10行");
  assert.equal(await page.locator("#pair-kinds button").count(), 4); // 選んでも候補は残る
  await page.screenshot({ path: root + "shots/html-kinds.png" });
  const over = await page.evaluate(() => { const b = document.getElementById("pair"); return b.scrollWidth > b.clientWidth; });
  assert.ok(!over);
});

await check("コード：Reactの閉じ忘れ", async (page) => {
  await load(page, "a.tsx", 'export function A() {\n  return (\n    <div className="a">\n      <div>\n        <b>あ</b>\n      <p>い</p>\n    </div>\n  );\n}\n');
  assert.equal(await pairText(page), "閉じていない <div>　4行");
  await page.locator("#pair-lonely").click();
  await tapCode(page, "い");
  assert.equal(await pairText(page), "<p> 〜 </p>　6行");
  await page.screenshot({ path: root + "shots/jsx.png" });
});

await check("コード：閉じ忘れを知らせる", async (page) => {
  await load(page, "bad.js", SAMPLE.replace("    }\n  }\n  return", "  }\n  return") + "\n".repeat(80) + "x();\n");
  assert.match(await pairText(page), /^閉じていない \{　2行。抜けは7行の \{ の後かも$/);
  await page.click("#pair-lonely");
  assert.equal(await page.locator("#code-view .bad").count(), 1);
  await page.screenshot({ path: root + "shots/code-bad.png" });
});

await check("コード：見ていた所のまま編集へ。自動字下げと閉じカッコ", async (page) => {
  await load(page, "long.js", Array.from({ length: 400 }, (_, i) => `function f${i}() {\n  return ${i};\n}\n`).join(""));
  await page.locator("#code-view").evaluate((n) => (n.scrollTop = 9000));
  await tapCode(page, await page.evaluate(() => { const v = document.getElementById("code-view").getBoundingClientRect(); return [...document.querySelectorAll("#code-view .ln")].find((l) => l.getBoundingClientRect().top > v.top + 200 && l.textContent.includes("return")).textContent.trim(); }));
  const line = await pairText(page);
  await page.click("#mode");
  const at = await body(page).evaluate((b) => b.value.slice(0, b.selectionStart).split("\n").length);
  assert.ok(line.includes(`${at - 1}行 〜`), `${line} / ${at}`);
  assert.ok((await body(page).evaluate((b) => b.scrollTop)) > 1000);
  await body(page).fill("");
  await body(page).focus();
  await page.keyboard.type("if (a) {");
  await page.keyboard.press("Enter");
  await page.keyboard.type("b();");
  await page.keyboard.press("Enter");
  await page.keyboard.type("}");
  assert.equal(await body(page).inputValue(), "if (a) {\n  b();\n}");
  await page.waitForFunction(() => document.querySelector("#pair span").textContent === "{ 1行 〜 } 3行");
  assert.equal(await page.locator("#backdrop mark").count(), 2);
  await page.screenshot({ path: root + "shots/code-edit.png" });
  await page.click("#pair-open");
  assert.equal(await body(page).evaluate((b) => b.selectionStart), 7);
});

await check("コード：字下げを整えて、1回で戻す。言語も変えられる", async (page) => {
  const flat = SAMPLE.replace(/^ +/gm, "");
  await load(page, "flat.js", flat);
  await page.click("#menu-open");
  await page.screenshot({ path: root + "shots/code-menu.png" });
  await page.click("#reindent");
  assert.equal(await page.locator("#code-view").evaluate((n) => n.textContent), SAMPLE);
  await page.click("#undo");
  assert.equal(await page.locator("#code-view").evaluate((n) => n.textContent), flat);
  await page.click("#menu-open");
  await page.selectOption("#language", "python");
  assert.ok(await page.locator("#reindent").isHidden());
  await page.click("#menu-close");
  const file = await download(page);
  assert.equal(file.name, "flat.py");
  await load(page, "a.ps1", "Write-Host 'あ'\n");
  assert.equal((await download(page)).data.toString("utf8"), "Write-Host 'あ'\n"); // BOMなしで開いたものは、BOMなしのまま
});

await check("文字コードと改行を選んで保存", async (page) => {
  await load(page, "a.txt", "あ〜\nい😀\n");
  await page.click("#menu-open");
  assert.equal(await page.locator("#save-encoding").inputValue(), "utf-8");
  assert.equal(await page.locator("#save-encoding option").count(), 3);
  await page.selectOption("#save-encoding", "shift_jis");
  await page.selectOption("#save-eol", "crlf");
  await page.evaluate(() => (document.getElementById("toast").hidden = true));
  await page.screenshot({ path: root + "shots/format.png" });
  await page.click("#save-as");
  await page.waitForSelector("#ask[open]");
  assert.match(await page.locator("#ask p").textContent(), /Shift_JISにない文字があります（2種類、最初は1行目）。〜 😀/);
  await page.screenshot({ path: root + "shots/format-ask.png" });
  const [d] = await Promise.all([page.waitForEvent("download"), page.click("#ask button >> nth=1")]);
  assert.equal(new TextDecoder("shift_jis").decode(await readFile(await d.path())), "あ～\r\nい?\r\n");
  assert.equal(await body(page).inputValue(), "あ〜\nい😀\n"); // メモの本文は変わらない
  await saved(page);
  await page.reload();
  await page.click("#menu-open");
  assert.equal(await page.locator("#save-encoding").inputValue(), "shift_jis"); // 選んだ形式は残る
  await page.click("#save-as");
  await page.click("#ask button >> nth=2"); // やめる
  await page.click("#menu-open");
  await page.click("#save-as");
  const [u] = await Promise.all([page.waitForEvent("download"), page.click("#ask button >> nth=0")]);
  assert.equal((await readFile(await u.path())).toString("utf8"), "あ〜\r\nい😀\r\n");
});

await check("バッチファイルは、日本語を足してもWindowsで読める形で保存する", async (page) => {
  await load(page, "run.bat", "@echo off\r\necho hello\r\n");
  await page.click("#mode");
  await body(page).press("Control+End");
  await page.keyboard.insertText("echo 表示");
  const { data } = await download(page);
  assert.equal(new TextDecoder("shift_jis").decode(data), "@echo off\r\necho hello\r\necho 表示");
});

await check("コード：危ない文字があっても、ただの文字として出す", async (page) => {
  const html = '<script>window.hit=1</script>\n<img src=x onerror="window.hit=1">\n&amp;&lt;b&gt;';
  await load(page, "x.html", html);
  assert.equal(await page.locator("#code-view").evaluate((n) => n.textContent), html);
  assert.equal(await page.evaluate(() => window.hit), undefined);
  assert.equal(await page.locator("#code-view img").count(), 0);
});

await check("普通のメモでも、改行で字下げを引き継ぐ", async (page) => {
  await body(page).focus();
  await page.keyboard.type("  - 牛乳");
  await page.keyboard.press("Enter");
  await page.keyboard.type("卵");
  assert.equal(await body(page).inputValue(), "  - 牛乳\n  卵");
  assert.ok(await page.locator("#pair").isHidden());
});

await check("コード：大きなファイルの速さ", async (page) => {
  const big = SAMPLE.repeat(500);
  let t = Date.now();
  await load(page, "big.js", big);
  await page.waitForSelector("#code-view .ln");
  console.log("      ", big.split("\n").length, "行のコードを開く", Date.now() - t, "ms");
  t = Date.now();
  await tapCode(page, "sum += item");
  console.log("       カッコの対を示す", Date.now() - t, "ms");
  await page.click("#mode");
  t = Date.now();
  await page.keyboard.type("0123456789");
  console.log("       編集で10文字入力", Date.now() - t, "ms");
});

await check("アプリ名・版番号・クレジット", async (page) => {
  assert.match(await page.locator("header .app-name").innerText(), /^ただのメモ v[\d.]+ ・ © 2026 SIKUMI LAB$/);
  await page.fill("#name", "とても長いタイトルを付けたメモの表示を確かめる");
  await saved(page);
  for (const width of [320, 360, 375, 412]) {
    await page.setViewportSize({ width, height: 860 });
    const hit = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("header .app-name"));
      const a = range.getBoundingClientRect();
      return ["new-here", "menu-open"].filter((id) => {
        const b = document.getElementById(id).getBoundingClientRect();
        return a.right > b.left && a.bottom > b.top + 1;
      });
    });
    assert.deepEqual(hit, [], `${width}px クレジットとボタンが重なる`);
    const gap = await page.evaluate(() => document.getElementById("status").getBoundingClientRect().left - document.getElementById("name").getBoundingClientRect().right);
    assert.ok(gap >= 0, `${width}px タイトルと保存済みが重なる ${gap}`);
    await page.screenshot({ path: `${root}shots/name-${width}.png` });
  }
  await page.screenshot({ path: root + "shots/name.png" });
  await page.click("#menu-open");
  assert.match(await page.locator("#menu .credit").textContent(), /ただのメモ v[\d.]+ ・ © 2026 SIKUMI LAB/);
  await page.screenshot({ path: root + "shots/menu.png" });
  await page.click("#menu-close");
  await page.click("#list-open");
  assert.ok(await page.locator("#list .credit").isVisible());
  await page.screenshot({ path: root + "shots/list-credit.png" });
});

await check("PCの画面", async (page) => {
  await load(page, "議事録.md", "# 打ち合わせ\n\n- 日程を決める\n- **資料**を送る\n");
  await page.waitForTimeout(300);
  await page.screenshot({ path: root + "shots/pc.png" });
}, { viewport: { width: 1200, height: 760 } });

await browser.close();
server.close();
console.log(failed ? `${failed}件失敗` : "すべて成功");
process.exit(failed ? 1 : 0);
