import test from "node:test";
import assert from "node:assert/strict";
import { findAll, replaceIn } from "../js/search.js";
import { decode, encode, splitFileName, fileNameOf } from "../js/files.js";
import { parseCsv, formatCsv, columnName } from "../js/csv.js";
import { Store, newMemo, ConflictError, memoKey } from "../js/store.js";
import { History } from "../js/history.js";

const re = (pattern, o = {}) => ({ pattern, regex: true, caseSensitive: false, ...o });
const all = (text, q, r) => replaceIn([text], q, r).texts[0];

test("設計書の置換例", () => {
  assert.equal(all("a\n\nb\n\n\nc", re("^\\n"), ""), "a\nb\nc");
  assert.equal(all("2026-12-24", re("(\\d{4})-(\\d{2})-(\\d{2})"), "$1/$2/$3"), "2026/12/24");
  assert.equal(all("a\n\nb", re("^(?=.)"), "- "), "- a\n\n- b");
});
test("置換文字の展開", () => {
  assert.equal(all("a,b", re(","), "\\n"), "a\nb");
  assert.equal(all("ab", re("(a)(b)"), "$2$1$$$3\\\\n"), "ba$$3\\n");
  assert.equal(all("ab", re("(?<x>a)"), "[$<x>$&]"), "[aa]b");
  assert.equal(all("a", re("a|(b)"), "<$1>"), "<>");
});
test("正規表現が切なら記号もただの文字", () => {
  assert.equal(all("1.5 x 115", { pattern: "1.5", regex: false }, "$1\\n"), "$1\\n x 115");
});
test("大文字小文字・0文字一致・絵文字・緩い書き方", () => {
  assert.equal(findAll(["aA"], re("a")).total, 2);
  assert.equal(findAll(["aA"], re("a", { caseSensitive: true })).total, 1);
  assert.equal(findAll(["ab"], re("")).total, 0);
  assert.equal(findAll(["ab"], re("x*")).total, 3);
  assert.equal(findAll(["😀"], re(".")).total, 1);
  assert.equal(findAll(["a-b"], re("a\\-b")).total, 1);
  assert.throws(() => findAll(["a"], re("(")), SyntaxError);
});
test("1か所だけ置換（前後の文脈も効く）", () => {
  const r = replaceIn(["ab ab", "ab"], re("(?<=a)b"), "X", { i: 0, start: 4 });
  assert.deepEqual(r, { texts: ["ab aX", "ab"], count: 1, caret: 5 });
});

test("文字コードの判別と保存", () => {
  const sjis = Uint8Array.from([0x93, 0xfa, 0x96, 0x7b, 0x0d, 0x0a, 0x31]);
  assert.deepEqual(decode(sjis), { encoding: "shift_jis", eol: "\r\n", text: "日本\n1" });
  const csv = encode({ text: "日,1\n", type: "csv", eol: "\r\n" });
  assert.deepEqual([...csv.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.deepEqual(decode(csv), { encoding: "utf-8", eol: "\r\n", text: "日,1\n" });
  assert.equal(encode({ text: "a", type: "md", eol: "\n" }).length, 1);
});
test("ファイル名", () => {
  assert.deepEqual(splitFileName("a.b.MD"), { name: "a.b", ext: "md", type: "md" });
  assert.equal(splitFileName("x.log").type, "txt");
  assert.equal(fileNameOf({ name: "", body: "\n# 1/2の件\n", type: "md" }), "1_2の件.md");
});

test("CSVは読んで書いても変わらない", () => {
  for (const [text, ext] of [
    ['a,"b,1","c\nd","e""f"\n1,2,3,4\n', "csv"],
    ["a,b\n\n1\n1,2,3", "csv"],
    ["a\tb\n1\t2\n", "tsv"],
    ["x\ny\n", "csv"],
    ["", "csv"],
    ["a,,\n,,\n", "csv"],
  ])
    assert.equal(formatCsv(parseCsv(text, ext)), text);
  assert.deepEqual(parseCsv('a,"c\nd"', "csv").rows, [["a", "c\nd"]]);
  assert.equal(parseCsv('a,"b', "csv").broken, true);
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ["A", "Z", "AA", "ZZ", "AAA"]);
});

class Mem {
  m = new Map();
  max = Infinity;
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i]; }
  getItem(k) { return this.m.get(k) ?? null; }
  removeItem(k) { this.m.delete(k); }
  setItem(k, v) { if (v.length > this.max) throw new Error("quota"); this.m.set(k, v); }
}
test("保存・競合・破損", () => {
  const mem = new Mem();
  const s = new Store(mem);
  const a = s.save(newMemo({ body: "1" }));
  const b = s.save({ ...a, body: "2" });
  assert.throws(() => s.save({ ...a, body: "3" }), ConflictError);
  assert.equal(s.get(a.id).body, "2");
  s.save({ ...a, body: "3" }, { force: true });
  assert.equal(s.get(b.id).body, "3");
  mem.setItem(memoKey("bad"), "{壊");
  mem.setItem(memoKey("future"), JSON.stringify({ v: 99, id: "future", body: "x" }));
  assert.equal(s.list().length, 1);
  assert.equal(mem.getItem("textmemo:broken:bad"), "{壊");
  assert.ok(mem.getItem(memoKey("future")));
  mem.max = 10;
  assert.throws(() => s.save(newMemo({ body: "long" })), /quota/);
});

test("元に戻す", () => {
  const h = new History("");
  h.push("a", 1, { merge: true, time: 0 });
  h.push("ab", 2, { merge: true, time: 100 });
  h.push("XY", 2);
  h.push("XYc", 3, { merge: true, time: 200 });
  assert.equal(h.undo().text, "XY");
  assert.equal(h.undo().text, "ab");
  assert.equal(h.undo().text, "");
  assert.equal(h.undo(), null);
  assert.equal(h.redo().text, "ab");
  h.push("z", 1, { from: 2 });
  assert.equal(h.undo().caret, 2);
  h.redo();
  assert.equal(h.redo(), null);
});

test("画面の版番号とオフライン用の版番号が同じ", async () => {
  const { readFile } = await import("node:fs/promises");
  const version = /PREFIX \+ "([\d.]+)"/.exec(await readFile(new URL("../sw.js", import.meta.url), "utf8"))[1];
  const shown = (await readFile(new URL("../index.html", import.meta.url), "utf8")).match(/v\d+\.\d+\.\d+/g);
  assert.deepEqual(shown, [`v${version}`, `v${version}`]);
});
