import test from "node:test";
import assert from "node:assert/strict";
import { blockRange, moveBlock, indentBlock, indentUnit } from "../js/lines.js";

/** 印を付けた文字の位置で操作する */
const at = (text, mark) => text.indexOf(mark);
const move = (text, mark, d) => moveBlock(text, at(text, mark), at(text, mark), d)?.text ?? null;

test("1行ずつ動かす・端では動かない", () => {
  assert.equal(move("a\nb\nc", "b", -1), "b\na\nc");
  assert.equal(move("a\nb\nc", "b", 1), "a\nc\nb");
  assert.equal(move("a\nb", "a", -1), null);
  assert.equal(move("a\nb", "b", 1), null);
  assert.equal(move("a\nb\n", "a", 1), "b\na\n");
  assert.equal(move("a\nb\n", "b", 1), null);
  assert.equal(moveBlock("a\n", 2, 2, -1), null);
  assert.equal(moveBlock("", 0, 0, 1), null);
});
test("ぶら下がる行ごと動かし、隣もまとまりで飛び越える", () => {
  const t = "A\n  a1\n\n  a2\nB\n  b1\nC";
  assert.equal(move(t, "A", 1), "B\n  b1\nA\n  a1\n\n  a2\nC");
  assert.equal(move(t, "B", -1), "B\n  b1\nA\n  a1\n\n  a2\nC");
  assert.equal(move(t, "C", -1), "A\n  a1\n\n  a2\nC\nB\n  b1");
});
test("親をまたいで隣へ移り、逆に動かすと元に戻る", () => {
  const t = "A\n  a1\nB\n  b1";
  const down = move(t, "a1", 1);
  assert.equal(down, "A\nB\n  a1\n  b1");
  assert.equal(move(down, "a1", -1), t);
});
test("空行は1行として越える", () => {
  assert.equal(move("a\n\nb", "b", -1), "a\nb\n");
  assert.equal(move("a\n\nb", "a", 1), "\na\nb");
});
test("どこを動かしても行は増減せず、選択は同じ文字を指す", () => {
  const t = "A\n  a1\n    x\n\n  a2\n\nB\n\tb1\n　c\nD\n";
  const sorted = (s) => s.split("\n").sort().join("|");
  for (let i = 0; i < t.length; i++)
    for (const d of [-1, 1]) {
      const r = moveBlock(t, i, i, d);
      if (!r) continue;
      assert.equal(sorted(r.text), sorted(t));
      assert.equal(r.text[r.start], t[i], `${i} ${d}`);
    }
});
test("複数行の選択", () => {
  const t = "a\nb\nc\nd";
  assert.equal(moveBlock(t, 2, 6, 1).text, "a\nd\nb\nc");
  assert.deepEqual(blockRange(t, 2, 4), { start: 2, end: 3 });
  const r = moveBlock(t, 2, 5, -1);
  assert.equal(r.text.slice(r.start, r.end), "b\nc");
});
test("字下げ", () => {
  const t = "A\n  a1\n\n  a2\nB";
  const r = indentBlock(t, 0, 1, 1, "  ");
  assert.equal(r.text, "  A\n    a1\n\n    a2\nB");
  assert.equal(r.text.slice(r.start, r.end), "A");
  assert.equal(indentBlock(r.text, r.start, r.end, -1, "  ").text, t);
  assert.equal(indentBlock(t, 0, 0, -1, "  ").text, "A\na1\n\na2\nB");
  assert.equal(indentBlock("a", 0, 0, -1, "  "), null);
  assert.equal(indentBlock("　　a", 0, 0, -1, "　").text, "　a");
  assert.equal(indentUnit("a", "md"), "    ");
  assert.equal(indentUnit("- a\n  - b", "md"), "  ");
  assert.equal(indentUnit("a\n\tb", "txt"), "\t");
});
