import test from "node:test";
import assert from "node:assert/strict";
import { diff, cancel, listChanges } from "../js/changes.js";
import { moveBlock, indentBlock } from "../js/lines.js";

const apply = (text, hunks) => [...hunks].reverse().reduce((t, h) => {
  assert.equal(t.slice(h.at, h.at + h.removed.length), h.removed);
  return t.slice(0, h.at) + h.added + t.slice(h.at + h.removed.length);
}, text);
const chain = (...texts) => texts.slice(1).map((after, i) => ({ before: texts[i], after, hunks: diff(texts[i], after) }));

let seed = 7;
const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
function edit(t) {
  const p = rnd(t.length + 1);
  const op = rnd(5);
  if (op === 0) return t.slice(0, p) + ["あ", "x\n", "\n", "猫と犬", "😀", "😁\n"][rnd(6)] + t.slice(p);
  if (op === 1) return t.slice(0, p) + t.slice(p + 1 + rnd(6));
  if (op === 2) return moveBlock(t, p, p, rnd(2) ? 1 : -1)?.text ?? t;
  if (op === 3) return indentBlock(t, p, p, rnd(2) ? 1 : -1, "  ")?.text ?? t;
  return t.replaceAll(["a", "あ", "x"][rnd(3)], ["b", "猫", ""][rnd(3)]);
}

test("差分を当てると必ず変更後になる（ランダム3,000回）", () => {
  let t = "a\n  b\nあいう\nx\n\n😀a\n";
  for (let i = 0; i < 3000; i++) {
    const n = t.length > 400 ? "a\nx\nあ\n" : edit(edit(t));
    assert.equal(apply(t, diff(t, n)), n);
    t = n;
  }
});
test("最後の変更の取り消しは「元に戻す」と同じ（ランダム）", () => {
  let t = "a\n  b\nあいう\nx\n";
  for (let i = 0; i < 2000; i++) {
    const n = t.length > 400 ? "a\nx\nあ\n" : edit(t);
    if (n !== t) assert.equal(cancel(chain(t, n), 0).text, t);
    t = n;
  }
});
test("離れた場所の変更は、どれを取り消しても他が残る（ランダム）", () => {
  for (let n = 0; n < 500; n++) {
    const lines = Array.from({ length: 12 }, (_, i) => `行${i}の内容`);
    const order = lines.map((_, i) => i).sort(() => rnd(3) - 1).slice(0, 6);
    const texts = [lines.join("\n")];
    const done = order.map((i) => [i, ["", `行${i}`, `行${i}の長い内容\n追加${i}`, `新${i}`][rnd(4)]]);
    const cur = [...lines];
    for (const [i, v] of done) { cur[i] = v; texts.push(cur.join("\n")); }
    const k = rnd(6);
    cur[done[k][0]] = lines[done[k][0]];
    assert.equal(cancel(chain(...texts), k).text, cur.join("\n"));
  }
});
test("同じ場所を後から書き直していたら取り消さない", () => {
  assert.equal(cancel(chain("abc", "aXXc", "aXYXc"), 0), null);
  assert.equal(cancel(chain("abc def", "abc ", "abc new"), 0), null);
  assert.equal(cancel(chain("a", "aB", "aBC"), 0).text, "aC"); // 続きを足しただけなら取り消せる
});
test("行を移動・字下げした後でも、前の変更を取り消せる", () => {
  assert.equal(cancel(chain("赤\n青\n黄", "赤色\n青\n黄", "青\n赤色\n黄", "青\n黄\n赤色"), 0).text, "青\n黄\n赤");
  assert.equal(cancel(chain("赤\n青\n黄", "赤色\n青\n黄", "  赤色\n  青\n黄"), 0).text, "  赤\n  青\n黄");
});
test("すべて置換の後に別の行を直しても、置換だけ取り消せる", () => {
  assert.equal(cancel(chain("猫1\n猫2\nz\n猫3", "犬1\n犬2\nz\n犬3", "犬1\n犬2\nZZ\n犬3"), 0).text, "猫1\n猫2\nZZ\n猫3");
});
test("一覧：続けて打った文字はまとめ、消す・置換は分ける", () => {
  const mk = (text, label, time, cancels) => ({ text, label, time, cancels });
  const items = [mk("", "", 0), mk("今日", "入力", 1000), mk("今日は", "入力", 3000), mk("今日は晴れ", "入力", 20000), mk("今日は", "入力", 21000), mk("明日は", "置換", 22000)];
  const list = listChanges(items);
  assert.deepEqual(list.map((c) => [c.hunks[0].removed, c.hunks[0].added]), [["", "今日は"], ["", "晴れ"], ["晴れ", ""], ["今日", "明日"]].map((x, i) => (i === 3 ? ["今", "明"] : x)));
  assert.equal(listChanges([mk("", "", 0), mk("赤い花\n空", "入力", 1000), mk("花\n空", "入力", 2000), mk("花\n空と海", "入力", 3000)]).length, 3);
  assert.equal(listChanges([mk("abcd", "", 0), mk("abc", "入力", 1000), mk("ab", "入力", 2000)]).length, 1);
  const undo = mk("今日は", "取り消し", 23000, items[5]);
  assert.equal(listChanges([...items, undo])[3].undone, true);
  assert.equal(listChanges([...items, undo, mk("明日は", "取り消し", 24000, undo)])[3].undone, false);
});
