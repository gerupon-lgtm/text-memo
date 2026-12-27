// プログラムコードの色分け・カッコの対応・字下げの計算（画面には触れない）
import hljs from "../vendor/highlight.js";
import powershell from "../vendor/highlight-powershell.js";
import dos from "../vendor/highlight-dos.js";
import vbscript from "../vendor/highlight-vbscript.js";
import dart from "../vendor/highlight-dart.js";
import { scanJsx } from "./jsx.js";

for (const [name, language] of Object.entries({ powershell, dos, vbscript, dart })) hljs.registerLanguage(name, language);

/** [識別名, 表示名, 拡張子（先頭が代表）] */
export const LANGUAGES = [
  ["javascript", "JavaScript", "js mjs cjs jsx"],
  ["typescript", "TypeScript", "ts tsx mts cts"],
  ["xml", "HTML・XML", "html htm xhtml xml svg vue"],
  ["css", "CSS", "css"],
  ["scss", "SCSS", "scss sass"],
  ["less", "Less", "less"],
  ["json", "JSON", "json jsonc webmanifest map"],
  ["python", "Python", "py pyw"],
  ["powershell", "PowerShell", "ps1 psm1 psd1"],
  ["dos", "バッチ", "bat cmd"],
  ["vbnet", "VB・VBA", "vb bas cls frm"],
  ["vbscript", "VBScript", "vbs"],
  ["bash", "シェル", "sh bash zsh"],
  ["sql", "SQL", "sql"],
  ["yaml", "YAML", "yml yaml"],
  ["ini", "INI・TOML", "ini toml conf cfg env"],
  ["c", "C", "c h"],
  ["cpp", "C++", "cpp cc cxx hpp ino"],
  ["csharp", "C#", "cs"],
  ["java", "Java", "java"],
  ["kotlin", "Kotlin", "kt kts"],
  ["swift", "Swift", "swift"],
  ["dart", "Dart", "dart"],
  ["go", "Go", "go"],
  ["rust", "Rust", "rs"],
  ["php", "PHP", "php"],
  ["ruby", "Ruby", "rb"],
  ["perl", "Perl", "pl pm"],
  ["r", "R", "r"],
  ["lua", "Lua", "lua"],
  ["diff", "差分", "diff patch"],
].map(([id, label, exts]) => ({ id, label, exts: exts.split(" ") }));

const byExt = new Map(LANGUAGES.flatMap(({ id, exts }) => exts.map((ext) => [ext, id])));
export const languageOf = (ext) => byExt.get(ext) ?? null;

/** これより長いと色分けをやめる（文字数） */
export const COLOR_LIMIT = 300_000;

const BRACE = new Set("javascript typescript css scss less json c cpp csharp java kotlin swift dart go rust".split(" "));
/** カッコが片方だけで使われる書き方があり、「閉じ忘れ」を断定できない言語 */
const LOOSE = new Set("bash dos diff ini perl php yaml".split(" "));
const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const OPTIONAL = new Set("html head body li p dt dd td th tr thead tbody tfoot option colgroup".split(" "));
const CLOSER = { "(": ")", "[": "]", "{": "}" };
const ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'" };

const isTemplate = (text) => text.includes("?>") || !/^\s*<\?php/.test(text);
/** 型の <T> を対として扱う言語 */
const GENERIC = new Set("typescript java csharp kotlin swift dart cpp rust".split(" "));

/**
 * `${…}` の中の正規表現に引用符があると（例 /[\\/:*?"<>|]/）、色分けの部品が文字列の始まりと取り違える。
 * その引用符だけを、長さを変えずに伏せて渡す。位置しか使わないので、表示する文字は変わらない
 */
const maskRegex = (text) =>
  text.replace(/(?<=\$\{[^\n]{0,200}[(,=]\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/(?=[dgimsuvy]*\s*[,).;])/g, (m) => m.replace(/["'`]/g, "_"));

/** 色分けの結果を、位置の付いた並び {start, end, cls, quiet, prose} に直す。quiet は文字列やコメントの中 */
function tokenize(text, lang) {
  const segments = [];
  if (!lang || text.length > COLOR_LIMIT) return { segments: [{ start: 0, end: text.length, cls: "", quiet: "", prose: true }] };
  // HTMLに埋め込んだPHPは、タグも読める方の辞書を使う
  const name = lang === "php" && isTemplate(text) ? "php-template" : lang;
  const html = hljs.highlight(lang === "javascript" || lang === "typescript" ? maskRegex(text) : text, { language: name, ignoreIllegals: true }).value;
  const stack = [];
  let at = 0;
  for (const [token, cls, entity] of html.matchAll(/<span class="([^"]*)">|<\/span>|&(amp|lt|gt|quot|#x27);|[^<&]+/g)) {
    if (cls !== undefined) {
      stack.push({ cls });
      continue;
    }
    if (token === "</span>") {
      stack.pop();
      continue;
    }
    const length = entity ? ENTITY[entity].length : token.length;
    let quiet = "";
    let language = lang;
    for (const { cls: c } of stack) {
      const kind = /^hljs-(comment|string|regexp|char|subst|doctag|quote)/.exec(c)?.[1];
      if (kind === "subst") quiet = "";
      else if (kind) quiet = quiet === "comment" || kind === "comment" || kind === "doctag" || kind === "quote" ? "comment" : "string";
      if (c.startsWith("language-")) language = c.slice(9);
    }
    const color = stack.findLast(({ cls: c }) => c.startsWith("hljs-"))?.cls ?? "";
    const prose = lang === "xml" && language === "xml";
    const last = segments.at(-1);
    if (last && last.cls === color && last.quiet === quiet && last.prose === prose) last.end = at + length;
    else segments.push({ start: at, end: at + length, cls: color, quiet, prose });
    at += length;
  }
  return { segments };
}

/** HTMLのタグを読む。「>」や引用符の書き忘れがあっても、次のタグから読み直せるようにする */
function scanTags(text) {
  const tags = [];
  const start = /<(?:!--|!\[CDATA\[|[?!]|\/?[A-Za-z])/g;
  for (let m; (m = start.exec(text)); ) {
    const at = m.index;
    const skip = { "<!--": "-->", "<![CDATA[": "]]>", "<?": "?>", "<!": ">" }[m[0]];
    if (skip) {
      const end = text.indexOf(skip, at + m[0].length);
      if (end < 0) break;
      start.lastIndex = end + skip.length;
      continue;
    }
    let i = at + m[0].length;
    let problem = "";
    for (; i < text.length && text[i] !== ">"; i++) {
      if (text.startsWith("<?", i)) {
        const end = text.indexOf("?>", i);
        i = end < 0 ? text.length : end + 1;
      } else if (text[i] === "<") {
        problem = "> がない";
        break;
      } else if ((text[i] === '"' || text[i] === "'") && /=\s*$/.test(text.slice(Math.max(at, i - 20), i))) {
        const end = text.indexOf(text[i], i + 1);
        const value = end < 0 ? text.slice(i + 1) : text.slice(i + 1, end);
        if (end < 0 || (/>[^]*\n[^]*<[/A-Za-z]/.test(value) && /=\s*$/.test(value)) ) {
          // 引用符が閉じていない。最初の「>」をタグの終わりとみなす
          problem = `${text[i]} が閉じていない`;
          const close = text.indexOf(">", i);
          i = close < 0 ? text.length : close;
          break;
        }
        i = end;
      }
    }
    if (i >= text.length && !problem) problem = "> がない";
    const closed = text[i] === ">";
    // 「>」がないときは、後ろの空白や改行を含めない
    const end = closed ? i + 1 : at + text.slice(at, i).trimEnd().length;
    const [, slash, name] = /^<(\/?)([^\s/>]*)/.exec(text.slice(at, end));
    tags.push({ start: at, end, problem });
    start.lastIndex = Math.max(end, at + 1);
    const raw = /^(script|style|textarea|title)$/i.exec(name);
    if (raw && !slash && closed && text[i - 1] !== "/") {
      const close = text.slice(end).search(new RegExp(`</${raw[0]}`, "i"));
      if (close < 0) break;
      start.lastIndex = end + close;
    }
  }
  return tags;
}

/** Map<string, T> のような型の < > を対にする。比較の < と紛れるものは対にしない */
function genericPairs(text, segments) {
  const masked = segments.map(({ start, end, quiet }) => (quiet ? " ".repeat(end - start) : text.slice(start, end))).join("");
  const marks = [];
  const used = new Set();
  for (const { index } of masked.matchAll(/[\w$]</g)) {
    const from = index + 1;
    if (used.has(from)) continue;
    const stack = [];
    const found = [];
    for (let i = from; i < Math.min(masked.length, from + 600); i++) {
      const ch = masked[i];
      if (ch === "<" || ch in CLOSER) stack.push(i);
      else if (ch === ">" && masked[i - 1] === "=") continue;
      else if (ch === ">" || ")]}".includes(ch)) {
        const open = stack.pop();
        if (open === undefined || (CLOSER[masked[open]] ?? ">") !== ch) break;
        if (ch === ">") found.push([open, i]);
        if (!stack.length) {
          for (const [a, b] of found) {
            used.add(a);
            marks.push([a, b]);
          }
          break;
        }
      } else if (/&&|\|\||[=!]=/.test(masked.slice(i, i + 2)) || (ch === ";" && masked[stack.at(-1)] !== "{")) break;
    }
  }
  return marks;
}

const bracket = (at, ch) => ({ at, end: at + 1, name: ch, open: ch in CLOSER, want: CLOSER[ch] });

/** 本文中のカッコは、同じタグの中で対になるものだけを示す（顔文字などがあるので閉じ忘れとは言わない） */
function loosePairs(loose, tags) {
  const pairs = [];
  let open = [];
  let next = 0;
  for (const mark of loose) {
    while (next < tags.length && tags[next].start < mark.at) {
      next++;
      open = [];
    }
    if (next && tags[next - 1].end > mark.at) continue; // タグの中
    if (mark.open) open.push(mark);
    else if (open.at(-1)?.want === mark.name) pairs.push({ open: open.pop(), close: mark, depth: open.length });
  }
  return pairs;
}

function typePairs(text, segments, tags) {
  const outside = genericPairs(text, segments).filter(([a]) => !tags.some((t) => t.start <= a && a < t.end));
  return outside.map(([a, b]) => ({ open: { at: a, end: a + 1, name: "<" }, close: { at: b, end: b + 1, name: ">" }, depth: 0 }));
}
const byPosition = (a, b) => a.open.at - b.open.at || b.close.at - a.close.at;

/** React（JSX／TSX）。JSXがなければ null */
function findJsxPairs(text, lang) {
  if (!/^(javascript|typescript)$/.test(lang) || text.length > COLOR_LIMIT) return null;
  const found = scanJsx(text);
  if (!found) return null;
  const { tags, problems, segments } = found;
  const pairs = [...found.pairs, ...loosePairs(found.loose, tags), ...(GENERIC.has(lang) ? typePairs(text, segments, tags) : [])].sort(byPosition);
  const alone = found.lonely.filter((m) => !problems.some((p) => p.at === m.at)).sort((a, b) => a.at - b.at);
  return { pairs, jsx: true, suspect: !problems.length && alone.some((m) => m.open) ? findSuspect(text, pairs) : null, lonely: [...problems, ...alone] };
}

function findPairs(text, lang, { segments }) {
  const small = Boolean(lang) && text.length <= COLOR_LIMIT;
  const markup = small && (lang === "xml" || (lang === "php" && isTemplate(text)));
  const tags = markup ? scanTags(text) : [];
  const marks = [];
  const loose = []; // HTMLの本文中のカッコ
  for (const { start, end, quiet, prose } of segments) {
    if (quiet || !small) continue;
    for (let i = start; i < end; i++) if ("()[]{}".includes(text[i])) (prose ? loose : marks).push(bracket(i, text[i]));
  }
  const pairs = [];
  const problems = [];
  for (const { start, end, problem } of tags) {
    const [, slash, name] = /^<(\/?)([^\s/>]*)/.exec(text.slice(start, end)) ?? [];
    if (name === undefined || name.startsWith("!") || name.startsWith("?")) continue;
    const key = name.toLowerCase();
    const mark = { at: start, end, name: `<${slash}${name}>`, tag: key, open: !slash, want: `</${key}>` };
    if (problem) problems.push({ ...mark, problem });
    if (!slash && (VOID.has(key) || text.slice(start, end).endsWith("/>"))) {
      if (!problem) pairs.push({ open: { at: start, end: start + 1, name: "<" }, close: { at: end - 1, end, name: ">" }, depth: 0 });
    } else marks.push(mark);
  }
  marks.sort((a, b) => a.at - b.at);

  const lonely = [];
  const stack = [];
  for (const mark of marks) {
    if (mark.open) {
      stack.push(mark);
      continue;
    }
    const key = mark.tag !== undefined ? `</${mark.tag}>` : mark.name;
    const hit = stack.findLastIndex((m) => m.want === key);
    if (hit < 0) {
      lonely.push(mark);
      continue;
    }
    lonely.push(...stack.splice(hit + 1));
    pairs.push({ open: stack.pop(), close: mark, depth: hit });
  }
  lonely.push(...stack);

  pairs.push(...loosePairs(loose, tags));
  if (small && GENERIC.has(lang)) pairs.push(...typePairs(text, segments, tags));
  pairs.sort(byPosition);

  // <p> や <li> は閉じを省ける。ほかの所で閉じている文章なら、閉じないのは書き忘れとみなす
  const strict = marks.some((m) => OPTIONAL.has(m.tag) && !m.open);
  const sure = (m) => (m.tag !== undefined ? !OPTIONAL.has(m.tag) || !m.open || strict : !LOOSE.has(lang));
  const alone = small ? lonely.filter(sure).sort((a, b) => a.at - b.at) : [];
  return {
    pairs,
    jsx: false,
    suspect: !problems.length && alone.some((m) => m.open) ? findSuspect(text, pairs) : null,
    lonely: [...problems, ...alone.filter((m) => !problems.some((p) => p.at === m.at))],
  };
}

/** 閉じ忘れの手がかり。閉じカッコの字下げが、開いた行より浅い対のうち最初に閉じるもの */
function findSuspect(text, pairs) {
  const odd = pairs.filter(({ open, close }) => {
    const [a, b] = [lineStart(text, open.at), lineStart(text, close.at)];
    return a !== b && !text.slice(b, close.at).trim() && close.at - b < leading(text.slice(a)).length;
  });
  return odd.length ? odd.reduce((x, y) => (y.close.at < x.close.at ? y : x)).open : null;
}

let last = {};
/** {segments, pairs, lonely, jsx}。直前と同じ文章なら計算し直さない */
export function analyze(text, lang) {
  if (last.text === text && last.lang === lang) return last.result;
  const tokens = tokenize(text, lang);
  last = { text, lang, result: { ...tokens, ...(findJsxPairs(text, lang) ?? findPairs(text, lang, tokens)) } };
  return last.result;
}

/** その位置に接しているカッコの対。なければ、囲んでいる一番内側の対 */
export function pairAt({ pairs }, offset) {
  const touch = (m) => m.at <= offset && offset < m.end;
  const size = ({ open, close }) => (touch(open) ? open.end - open.at : close.end - close.at);
  const hits = pairs.filter((p) => touch(p.open) || touch(p.close));
  return (
    (hits.length ? hits.reduce((a, b) => (size(b) < size(a) ? b : a)) : null) ??
    pairs.find((p) => p.open.end === offset || p.close.end === offset) ??
    pairs.findLast((p) => p.open.end <= offset && offset <= p.close.at) ??
    null
  );
}

/** pair と、それを囲む対のうち、種類（( [ { < タグ）ごとに一番内側のもの。内側から順に並ぶ */
export function kindsAround({ pairs }, pair) {
  const kinds = new Map();
  const around = pairs.filter((p) => p.open.at <= pair.open.at && p.close.end >= pair.close.end);
  for (const p of around.reverse()) {
    const kind = p.open.tag === undefined ? p.open.name : "tag";
    if (!kinds.has(kind)) kinds.set(kind, p);
  }
  return [...kinds.values()];
}

/** 一つ外側の対 */
export const outerPair = ({ pairs }, pair) => pairs.findLast((p) => p.open.at < pair.open.at && p.close.end > pair.close.at) ?? null;

const leading = (line) => /^[\t \u3000]*/.exec(line)[0];
const lineStart = (text, at) => text.lastIndexOf("\n", at - 1) + 1;

/** 改行を打った直後の文章に、前の行の字下げを足す。caret は改行の直後 */
export function indentNewline(text, caret, lang, unit) {
  const from = lineStart(text, caret - 1);
  const line = text.slice(from, caret - 1);
  const base = leading(line);
  let rest = text.slice(caret);
  let extra = "";
  let tail = "";
  if (lang) {
    rest = rest.replace(/^[\t ]+/, "");
    const bracket = /[([{][\t ]*$/.exec(line)?.[0][0];
    const tag = lang === "xml" ? /<([a-zA-Z][\w:-]*)(?:[^<>"']|"[^"]*"|'[^']*')*>[\t ]*$/.exec(line) : null;
    const opens = bracket || (tag && !tag[0].trimEnd().endsWith("/>") && !VOID.has(tag[1].toLowerCase())) || (/^(python|yaml)$/.test(lang) && /:[\t ]*$/.test(line));
    if (opens) extra = unit;
    if ((bracket && rest.startsWith(CLOSER[bracket])) || (opens && tag && rest.toLowerCase().startsWith(`</${tag[1].toLowerCase()}`))) tail = "\n" + base;
  }
  const add = base + extra;
  if (!add && !tail && rest.length === text.length - caret) return null;
  return { text: text.slice(0, caret) + add + tail + rest, caret: caret + add.length };
}

/** 行の最初に閉じカッコを打ったとき、開いた行の字下げにそろえる */
export function alignCloser(text, caret, lang) {
  if (!lang || !")]}".includes(text[caret - 1] ?? " ")) return null;
  const from = lineStart(text, caret - 1);
  const now = text.slice(from, caret - 1);
  if (now.trim()) return null;
  const pair = analyze(text, lang).pairs.find((p) => p.close.at === caret - 1);
  if (!pair) return null;
  const want = leading(text.slice(lineStart(text, pair.open.at)));
  if (want === now) return null;
  return { text: text.slice(0, from) + want + text.slice(caret - 1), caret: from + want.length + 1 };
}

export const canReindent = (lang) => BRACE.has(lang);

/** カッコの深さに合わせて、行頭の空白だけを付け直す。文字列の途中の行には触らない */
export function reindent(text, lang, unit) {
  const { segments, pairs } = analyze(text, lang);
  const chars = [...segments].map(({ start, end, quiet }) => {
    const part = text.slice(start, end);
    return quiet ? part.replace(/[^\n]/g, quiet === "comment" ? " " : "x") : part;
  });
  const masked = chars.join("").split("\n");
  const lines = text.split("\n");
  const starts = [];
  lines.reduce((at, l) => (starts.push(at), at + l.length + 1), 0);
  const lineOf = (at) => {
    let [a, b] = [0, starts.length - 1];
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (starts[m] <= at) a = m;
      else b = m - 1;
    }
    return a;
  };
  const inside = new Map(); // 行 → その行頭をまたいでいる文字列・コメント
  for (const s of segments) if (s.quiet) for (let i = lineOf(s.start) + 1; i < lines.length && starts[i] < s.end; i++) inside.set(i, s);

  const opens = pairs.map((p) => ({ ...p, line: lineOf(p.open.at), endLine: lineOf(p.close.at) }));
  const closers = new Map(opens.map((p) => [p.close.at, p]));
  const chained = /^(javascript|typescript|java|csharp|kotlin|swift|dart|c|cpp|rust)$/.test(lang);
  const level = [];
  const out = [];
  let stack = [];
  let next = 0;
  let previous = null; // 直前のコードの行 {code, top, i}
  lines.forEach((line, i) => {
    stack = stack.filter((p) => p.close.at >= starts[i]);
    const top = stack.at(-1);
    const base = top ? level[top.line] + 1 : 0;
    const code = masked[i].trim();
    const span = inside.get(i);
    const switching = top && top.open.name === "{" && /\b(switch|select)\b/.test(masked[top.line]);
    level[i] = base;
    if (span?.quiet === "string") {
      level[i] = level[lineOf(span.start)];
      out.push(line);
    } else if (span) {
      // 複数行のコメントは、始まりの行がずれた分だけ動かす
      const head = lineOf(span.start);
      level[i] = level[head];
      const was = leading(lines[head]);
      const now = leading(line);
      out.push(!line.trim() ? "" : now.startsWith(was) ? leading(out[head]) + line.slice(was.length) : line);
    } else if (!line.trim()) out.push("");
    else if (/^(c|cpp|csharp)$/.test(lang) && line.trimStart().startsWith("#")) out.push(line);
    else {
      const closer = closers.get(starts[i] + leading(line).length);
      if (closer) level[i] = level[closer.line];
      else if (switching) level[i] = base + (/^(case\b|default\b)/.test(code) ? 0 : 1) - (lang === "go" ? 1 : 0);
      const dotted = chained && previous && /^(\.(?!\.)|\?\.)/.test(code); // .then() などの続き
      if (dotted) level[i]++;
      else if (!closer && chained && previous && previous.top === top) {
        const listed = top && top.open.name !== "{"; // ( ) や [ ] の中では、演算子の続きも同じ深さに並べる
        const goesOn = !listed && (/^(\?|:|&&|\|\||\+(?!\+)|=)/.test(code) || /(^|[^=!<>+])=$|=>$|&&$|\|\|$|[^+]\+$|\?$/.test(previous.code));
        if (/^(}\s*)?(else\s+)?(if|for|while)\b.*\)$|\belse$/.test(previous.code)) level[i] = level[previous.i] + 1;
        else if (goesOn) level[i]++;
      }
      out.push(unit.repeat(level[i]) + line.trimStart());
    }
    if (code) previous = { code, top, i };
    const end = starts[i] + line.length;
    while (next < opens.length && opens[next].open.at < end) stack.push(opens[next++]);
  });
  return out.join("\n");
}
