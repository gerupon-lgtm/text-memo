import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyze, pairAt, outerPair, indentNewline, alignCloser, reindent, canReindent, languageOf, LANGUAGES } from "../js/code.js";

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");
const names = (list) => list.map((m) => m.name);
const press = (text, lang, unit = "  ") => {
  const caret = text.indexOf("|");
  const typed = text.slice(0, caret) + "\n" + text.slice(caret + 1);
  const r = indentNewline(typed, caret + 1, lang, unit) ?? { text: typed, caret: caret + 1 };
  return r.text.slice(0, r.caret) + "|" + r.text.slice(r.caret);
};

test("どの言語も色分けでき、文字は1文字も変わらない", () => {
  const sample = '日本語 <b class="x">&amp; "a" \'b\' {[(1)]} /* c */ // d # e -- f 😀\n\n\tif (a < b && c > d) { return `x${y}`; }\n';
  for (const { id } of LANGUAGES) {
    const { segments } = analyze(sample, id);
    assert.equal(segments.map((s) => sample.slice(s.start, s.end)).join(""), sample, id);
  }
  assert.equal(languageOf("ps1"), "powershell");
  assert.equal(languageOf("txt"), null);
});
test("カッコの対：文字列とコメントの中は数えない", () => {
  const t = 'f("(", `a${g(1)}b`); // )\nif (x) { /* } */ y(); }';
  const { pairs, lonely } = analyze(t, "javascript");
  assert.deepEqual(names(lonely), []);
  assert.equal(pairs.length, 6);
  const brace = pairAt({ pairs }, t.indexOf("y()"));
  assert.equal(t.slice(brace.open.at), "{ /* } */ y(); }");
  assert.equal(brace.close.at, t.length - 1);
  assert.equal(pairAt({ pairs }, 0), null);
});
test("閉じ忘れ・開き忘れを見つける", () => {
  assert.deepEqual(names(analyze("function f() {\n  if (a) {\n    b();\n}\n", "javascript").lonely), ["{"]);
  assert.deepEqual(names(analyze("a(b));", "javascript").lonely), [")"]);
  assert.deepEqual(names(analyze('{"a": [1, 2}', "json").lonely), ["["]);
  assert.deepEqual(names(analyze("case x in a) ;; esac", "bash").lonely), []);
});
test("閉じ忘れていそうな所を、字下げから見つける", () => {
  const a = analyze("f() {\n  for (x) {\n    if (a) {\n      b();\n  }\n}\n", "javascript");
  assert.equal(a.lonely[0].at, 4);
  assert.equal(a.suspect.at, "f() {\n  for (x) {\n    if (a) ".length);
  assert.equal(analyze("f() {\n  b();\n}\n", "javascript").suspect, null);
});
test("HTMLはタグの対も示す", () => {
  const t = '<div>\n<p>文 :) <br>\n<span>x</span>\n<script>if (a) { b(); }</script></div>';
  const a = analyze(t, "xml");
  assert.deepEqual(names(a.lonely), []);
  assert.equal(pairAt(a, t.indexOf("文")).open.name, "<div>"); // <p> は閉じを省略できる
  assert.equal(pairAt(a, t.indexOf("b()")).open.name, "{");
  assert.equal(outerPair(a, pairAt(a, t.indexOf("b()"))).open.name, "<script>");
  assert.deepEqual(names(analyze("<div><span></div>", "xml").lonely), ["<span>"]);
});
test("JSXでは閉じ忘れを断定しない", () => {
  const a = analyze("const a = () => <div onClick={() => { x(); }}>{b && <b>c</b>}</div>;", "javascript");
  assert.equal(a.jsx, true);
  assert.deepEqual(a.lonely, []);
});
test("改行で字下げを引き継ぐ・カッコの後は1段深くする", () => {
  assert.equal(press("  - a|", null), "  - a\n  |");
  assert.equal(press("　全角|", null), "　全角\n　|");
  assert.equal(press("a| b", null), "a\n| b");
  assert.equal(press("  if (a) {|", "javascript"), "  if (a) {\n    |");
  assert.equal(press("  if (a) {|}", "javascript"), "  if (a) {\n    |\n  }");
  assert.equal(press("  a();| b();", "javascript"), "  a();\n  |b();");
  assert.equal(press("def f():|", "python", "    "), "def f():\n    |");
  assert.equal(press(" <div class='a'>|</div>", "xml"), " <div class='a'>\n   |\n </div>");
  assert.equal(press("<br>|", "xml"), "<br>\n|");
  assert.equal(press("<p>a</p>|", "xml"), "<p>a</p>\n|");
});
test("閉じカッコを打つと、開いた行にそろう", () => {
  const t = "  if (a) {\n    b();\n    }";
  const r = alignCloser(t, t.length, "javascript");
  assert.equal(r.text, "  if (a) {\n    b();\n  }");
  assert.equal(r.caret, r.text.length);
  assert.equal(alignCloser("f(a)", 4, "javascript"), null);
});
test("字下げを全部消しても、このアプリ自身のコードが元どおりになる", async () => {
  for (const name of ["js/app.js", "js/code.js", "js/changes.js", "js/lines.js", "js/store.js", "js/search-client.js", "sw.js", "style.css", "manifest.webmanifest"]) {
    const lang = languageOf(name.split(".").pop());
    const text = await read(name);
    // 複数行のコメントの内側は、頭の「 *」の空白を残す
    const flat = text.replace(/^[ \t]+(?!\*)/gm, "");
    assert.equal(reindent(flat, lang, "  "), text, name);
  }
});
test("字下げを整えても、行頭の空白以外は変わらない", async () => {
  const text = "switch (a) {\ncase 1:\nif (b)\nc();\nelse {\nd();\n}\nbreak;\ndefault:\n}\nconst s = `x\n   y {\nz`;\nfoo({\na: 1,\n})\n.then(() => {\nx();\n});\n}\n";
  assert.equal(reindent(text, "javascript", "  "),
    "switch (a) {\n  case 1:\n    if (b)\n      c();\n    else {\n      d();\n    }\n    break;\n  default:\n}\nconst s = `x\n   y {\nz`;\nfoo({\n  a: 1,\n})\n  .then(() => {\n    x();\n  });\n}\n");
  assert.equal(reindent("switch a {\ncase 1:\nb()\n}", "go", "\t"), "switch a {\ncase 1:\n\tb()\n}");
  assert.equal(reindent("#if A\nint f() {\n#define B\nreturn 1;\n}", "c", "    "), "#if A\nint f() {\n#define B\n    return 1;\n}");
  assert.equal(canReindent("python"), false);
  // 壊れたコードをでたらめに作っても、文字が消えたり止まったりしない
  let seed = 3;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const bits = ["{", "}", "(", ")", "[", "]", "\n", "\n", "  ", "a", "'", '"', "`", "${", "/*", "*/", "//", "<div>", "</div>", "case ", "if (x)", "else", ";", "😀", "#"];
  for (let i = 0; i < 1500; i++) {
    const t = Array.from({ length: 30 }, () => bits[rnd(bits.length)]).join("");
    const lang = ["javascript", "typescript", "css", "json", "c", "go"][rnd(6)];
    const r = reindent(t, lang, "  ");
    assert.deepEqual(r.split("\n").map((l) => l.trimStart()), t.split("\n").map((l) => l.trimStart()));
    const a = analyze(t, lang);
    for (const p of a.pairs) assert.ok(p.open.end <= p.close.at);
    pairAt(a, rnd(t.length + 1));
    indentNewline(t, 1 + rnd(t.length), lang, "  ");
  }
});
