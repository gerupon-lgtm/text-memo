import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyze, pairAt, outerPair, kindsAround, indentNewline, alignCloser, reindent, canReindent, languageOf, LANGUAGES } from "../js/code.js";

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
const told = (t, lang) => analyze(t, lang).lonely.map((m) => `${m.name}${t.slice(0, m.at).split("\n").length}${m.problem ?? ""}`);
test("HTML：タグの閉じ忘れ、「>」や引用符の書き忘れ", () => {
  assert.deepEqual(told("<body>\n<p>a\n<p>b</p>\n<ul>\n<li>x\n<li>y</li>\n</ul>\n</body>", "xml"), ["<p>2", "<li>5"]);
  assert.deepEqual(told("<ul>\n<li>a\n<li>b\n</ul>\n<p>x\n<p>y", "xml"), []); // わざと省く書き方
  assert.deepEqual(told("<div>\n</p>\n</div>", "xml"), ["</p>2"]);
  assert.deepEqual(told('<div class="a"\n  <p>x</p>\n</div>', "xml"), ["<div>1> がない"]);
  assert.deepEqual(told('<div class="a>\n  <p>x</p>\n</div>\n<b class="c">y</b>', "xml"), ['<div>1" が閉じていない']);
  assert.deepEqual(told("<div>\n</div\n<p>x</p>", "xml"), ["</div>2> がない"]);
  assert.deepEqual(told('<!-- <div> --><!doctype html><a title="a > b" href=x>c</a><br><img src="a"/><script>if (a < b) { s = "<div>"; }</script>', "xml"), []);
  assert.deepEqual(told('<div <?php if ($a > 1) { ?>class="x"<?php } ?>>\n<span>\n</div>', "php"), ["<span>2"]);
});
test("HTML本文のカッコ、< >、型の < > も対になる", () => {
  const at = (t, lang, needle) => { const p = pairAt(analyze(t, lang), t.indexOf(needle)); return p && t.slice(p.open.at, p.close.end); };
  assert.equal(at("<p>あ (い [う]) :) </p>", "xml", "う"), "[う]");
  assert.equal(at("<p>あ (い [う]) :) </p>", "xml", "い"), "(い [う])");
  assert.equal(at("<p>a<br>b</p>", "xml", "<br>"), "<br>");
  assert.equal(at("const m: Map<string, Array<number>> = f(a < b, c > d);", "typescript", "number"), "<number>");
  assert.equal(at("const m: Map<string, Array<number>> = f(a < b, c > d);", "typescript", "b, c"), "(a < b, c > d)");
  assert.equal(at("for (let i=0; i<n; i++) { if (a>b) c(); }", "typescript", "n;"), "(let i=0; i<n; i++)");
});
test("囲んでいるカッコを種類ごとに選べる", () => {
  const t = "<script>f([1, () => { g((x)); }]);</script>";
  const a = analyze(t, "xml");
  assert.deepEqual(kindsAround(a, pairAt(a, t.indexOf("x)"))).map((p) => p.open.name), ["(", "{", "[", "<script>"]);
});
test("埋め込みの中の、引用符を含む正規表現を読み違えない", () => {
  const t = 'function f() {\n  a = `${(b || c).replace(/[\\\\/:*?"<>|]/g, "_")}.dxf`;\n  g("{");\n}';
  assert.deepEqual(told(t, "javascript"), []);
  assert.deepEqual(told(t.slice(0, -1), "javascript"), ["{1"]);
});
test("React（JSX／TSX）：正しいコードでは何も言わない", () => {
  const ok = `// <div>
const a = () => <div onClick={() => { x("}"); }} title="a > b" {...rest}>{b && <b>c</b>}{/* </p> */} it's :) 1/2 // x</div>;
const id = <T,>(x: T): Array<T> => (i++ < n ? [x] : x! < 3 ? /["'<]/.test(x) : []);
const f = <T extends object>(m: Map<string, T>) => <><Select<Item> value={m} /><img src='a' /></>;
if (a) /[)}"]/.test(b);
const s = \`<div>\${list.map((v) => <li key={v}>{v}</li>)}</p>\`;`;
  assert.equal(analyze(ok, "typescript").jsx, true);
  assert.deepEqual(told(ok, "typescript"), []);
  assert.equal(analyze("const a = `<b>${x}</b>`; for (;i<n;) {}", "javascript").jsx, false);
  assert.equal(analyze("const t = `\nreturn (\n  <div>\n`;", "javascript").jsx, false);
});
test("React（JSX／TSX）：閉じ忘れを、その場所で知らせる", () => {
  const ok = `function A() {
  return (
    <div className="a">
      <div>
        <Item name="x" onPick={() => { go(1); }} />
        {list.map((v) => (
          <li key={v}>{v}</li>
        ))}
      </div>
      <p>text</p>
    </div>
  );
}
const B = () => <p>b</p>;
`;
  const cut = (from, to = "") => told(ok.replace(from, to), "javascript");
  assert.deepEqual(cut("", ""), []);
  assert.deepEqual(cut("      </div>\n"), ["<div>4"]); // 同じ名前の入れ子でも、内側を指す
  assert.deepEqual(cut("    </div>\n  );", "  );"), ["<div>3"]);
  assert.deepEqual(cut("text</p>", "text"), ["<p>10"]);
  assert.deepEqual(cut("{v}</li>", "{v</li>"), ["{7"]);
  assert.deepEqual(cut("</li>"), ["<li>7"]);
  assert.deepEqual(cut("go(1); }", "go(1); "), ["{5"]);
  assert.deepEqual(cut("<p>text"), ["</p>10"]);
  assert.deepEqual(cut(' name="x"', ' name="x'), ['<Item>5" が閉じていない']);
  assert.deepEqual(cut("<div className=\"a\">", "<div className=\"a\""), ["<div>3> がない"]);
  assert.deepEqual(told('const P = () => (\n  <p className="a">{x}\n);\n', "javascript"), ["<p>2"]);
});
test("React（JSX／TSX）：タグとカッコの対", () => {
  const t = "const a = () => (<ul>{b.map((v) => <li key={v}>(あ)</li>)}</ul>);";
  const at = (needle) => { const p = pairAt(analyze(t, "javascript"), t.indexOf(needle)); return t.slice(p.open.at, p.close.end); };
  assert.equal(at("あ"), "(あ)");
  assert.equal(at("</li>"), "<li key={v}>(あ)</li>");
  assert.equal(at("<ul>"), "<ul>{b.map((v) => <li key={v}>(あ)</li>)}</ul>");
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
  const tagBits = ["<", ">", "</", "/>", "<div", "<p>", "</p>", '="', "'", "=", "<!--", "-->", "<?", "?>", "<script>", "</script>", "a", " ", "\n", "(", ")"];
  for (let i = 0; i < 3000; i++) {
    const t = Array.from({ length: 25 }, () => tagBits[rnd(tagBits.length)]).join("");
    for (const p of analyze(t, ["xml", "php"][i % 2]).pairs) assert.ok(p.open.end <= p.close.at, t);
  }
  const jsxBits = ["<a>", "</a>", "<", ">", "/>", "{", "}", "(", ")", "`", "${", '"', "=", "\n", ")\n", "return ", "/", "x", "=>", "<b c="];
  for (let i = 0; i < 6000; i++) {
    const t = "return <a>" + Array.from({ length: 30 }, () => jsxBits[rnd(jsxBits.length)]).join("") + "</a>";
    const { pairs, lonely, segments } = analyze(t, "typescript");
    for (const p of pairs) assert.ok(p.open.end <= p.close.at, t);
    for (const m of lonely) assert.ok(m.at >= 0 && m.at < m.end && m.end <= t.length, t);
    assert.equal(segments.at(-1).end, t.length, t);
  }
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
