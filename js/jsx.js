// React のコード（JSX／TSX）専用の読み取り。
// 「JavaScriptの部分」「タグの中」「タグに挟まれた本文」を区別しながら、カッコとタグの対を作る。
// 対が合わないときは、読み違えたまま最後まで進まないように、本文が終わっていそうな所まで戻って読み直す。

const CLOSER = { "(": ")", "[": "]", "{": "}" };
const NAME = /[A-Za-z_$][\w$]*(?:[-.:][\w$]+)*/y;
const WORD = /[\w$\u0080-\uffff]+/y;
const REGEX = /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;
// この語の後には値が来る（＝「<」はタグの始まり、「/」は正規表現の始まり）
const BEFORE_VALUE = new Set("return typeof case do else in of new void delete throw instanceof yield await default".split(" "));
// 本文の行頭に「)」だけがある所。閉じ忘れたタグの本文は、ここで終わっていた可能性が高い
const TEXT_END = /\)[ \t]*(?:[;,)\]}]|\r?\n|$)/y;
const MAX_RETRY = 50;

const match = (re, text, at) => ((re.lastIndex = at), re.exec(text)?.[0]);

// 値としてタグが置かれている所。閉じるタグが1つもなくても、ここから JSX だと分かる
const STARTS = /(?:\breturn|=>|=)\s*\(\s*\n\s*<[A-Za-z>]|(?:\breturn|=>)\s*\(?\s*<[A-Za-z][\w.]*\s+[\w-]+=["{]/;

/** JSXが見つからなければ null */
export function scanJsx(text) {
  const sure = STARTS.test(text);
  if (!sure && !/<\/[A-Za-z_$>]|\/>/.test(text)) return null;
  const first = scan(text, sure, false);
  if (!first?.lonely.length) return first;
  // 誤りがあるときだけ、字下げも手がかりにして場所を絞る（正しいコードの字下げの乱れは誤りと言わない）
  const second = scan(text, sure, true);
  return second?.lonely.length ? second : first;
}

function scan(text, sure, byIndent) {
  const n = text.length;
  let out = { pairs: [], lonely: [], problems: [], tags: [], loose: [], quiet: [] };
  let stack = []; // {kind: "bracket" | "element" | "tag" | "template", …}
  let i = 0;
  let value = false; // 直前までで値が終わっているか（終わっていれば「<」は比較、「/」は割り算）
  let elements = 0;
  let retry = 0;

  const top = () => stack.at(-1);
  const indent = (at) => /^[\t ]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1, at))[0].length;
  const leads = (at) => !text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trim();
  /** 行頭の閉じと同じ字下げの相手が、候補 hit より外側にあればそちらを選ぶ */
  function aligned(hit, at, same, passes) {
    if (!byIndent || hit < 0 || !leads(at)) return hit;
    const want = indent(at);
    if (indent(stack[hit].mark.at) <= want) return hit;
    for (let h = hit - 1; h >= 0 && passes(stack[h]); h--) if (same(stack[h])) {
      const now = indent(stack[h].mark.at);
      if (now === want) return h;
      if (now < want) break;
    }
    return hit;
  }
  const quiet = (start, end, kind) => end > start && out.quiet.push({ start, end, quiet: kind });
  const drop = (frames) => out.lonely.push(...frames.filter((f) => f.mark).map((f) => f.mark));
  const bracket = (at, ch) => ({ at, end: at + 1, name: ch, open: ch in CLOSER, want: CLOSER[ch] });

  /** 閉じ忘れと分かったとき、本文が終わっていそうな所まで戻る */
  function goBack(from) {
    const frames = stack.slice(from).filter((f) => f.doubt);
    if (!frames.length || retry++ >= MAX_RETRY) return false;
    const { at, frames: then, sizes } = frames.reduce((a, b) => (b.doubt.at < a.doubt.at ? b : a)).doubt;
    for (const key in sizes) out[key].length = sizes[key];
    const keep = then.findLastIndex((f) => f.kind !== "element") + 1;
    drop(then.slice(keep));
    stack = then.slice(0, keep);
    i = at;
    value = true;
    return true;
  }

  function closeBracket(ch) {
    const mark = bracket(i, ch);
    let hit = stack.length - 1;
    while (hit >= 0 && stack[hit].kind === "bracket" && stack[hit].mark.want !== ch) hit--;
    if (stack[hit]?.kind === "bracket") hit = aligned(hit, i, (f) => f.mark.want === ch, (f) => f.kind === "bracket");
    i++;
    value = true;
    if (hit < 0 || stack[hit].kind !== "bracket") return void out.lonely.push(mark);
    drop(stack.splice(hit + 1));
    const frame = stack.pop();
    out.pairs.push({ open: frame.mark, close: mark, depth: hit });
    if (frame.condition) value = false; // if (…) の後
  }

  function closeTag() {
    const start = i;
    const name = match(NAME, text, i + 2) ?? "";
    let end = i + 2 + name.length;
    const gap = /\s*/y;
    gap.lastIndex = end;
    gap.exec(text);
    const closed = text[gap.lastIndex] === ">";
    if (closed) end = gap.lastIndex + 1;
    const mark = { at: start, end, name: `</${name}>`, tag: name, open: false };
    out.tags.push({ start, end });
    if (!closed) out.problems.push({ ...mark, problem: "> がない" });
    i = end;
    value = true;
    elements++;
    let hit = stack.findLastIndex((f) => f.kind === "element" && f.mark.tag === name);
    // 文字の埋め込み `${ }` の外にあるタグとは対にしない
    if (stack.slice(hit + 1).some((f) => f.kind === "template" || f.kind === "tag")) hit = -1;
    hit = aligned(hit, start, (f) => f.kind === "element" && f.mark.tag === name, (f) => f.kind === "element");
    if (hit < 0) return void out.lonely.push(mark);
    drop(stack.splice(hit + 1));
    out.pairs.push({ open: stack.pop().mark, close: mark, depth: hit });
  }

  const isElement = () => {
    if (!/[A-Za-z_$>]/.test(text[i + 1] ?? "")) return false;
    if (text[i + 1] === ">") return true;
    const name = match(NAME, text, i + 1);
    const rest = text.slice(i + 1 + name.length, i + 1 + name.length + 40);
    if (/^\s*,|^\s+extends\s|^\s*=[^{"'<]/.test(rest)) return false; // <T,>(…) や <T extends X>(…)
    return !(rest.startsWith(">(") && !text.includes(`</${name}`)); // <T>(…) => …
  };

  function openTag() {
    const start = i;
    const name = match(NAME, text, i + 1) ?? "";
    i += 1 + name.length;
    if (text[i] === "<") {
      // <Select<Item> …> の型
      let depth = 0;
      for (; i < n; i++) {
        if (text[i] === "<") depth++;
        else if (text[i] === ">" && text[i - 1] !== "=" && !--depth) break;
      }
      i++;
    }
    stack.push({ kind: "tag", start, name });
  }

  function endTag(end, { self = false, problem = "" } = {}) {
    const { start, name } = stack.pop();
    const mark = { at: start, end, name: `<${name}>`, tag: name, open: true, want: `</${name}>` };
    out.tags.push({ start, end });
    if (problem) out.problems.push({ ...mark, problem });
    if (self) {
      out.pairs.push({ open: { at: start, end: start + 1, name: "<" }, close: { at: end - 1, end, name: ">" }, depth: 0 });
      value = true;
      elements++;
    } else stack.push({ kind: "element", mark, doubt: null });
  }

  function comment() {
    const line = text.startsWith("//", i);
    if (!line && !text.startsWith("/*", i)) return false;
    let end = text.indexOf(line ? "\n" : "*/", i + 2);
    end = end < 0 ? n : line ? end : end + 2;
    quiet(i, end, "comment");
    i = end;
    return true;
  }

  function inTag() {
    const ch = text[i];
    if (/\s/.test(ch)) return void i++;
    if (comment()) return;
    const start = top().start;
    if (ch === ">") return endTag(++i);
    if (ch === "/" && text[i + 1] === ">") return endTag((i += 2), { self: true });
    if (ch === '"' || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      const inner = end < 0 ? text.slice(i + 1) : text.slice(i + 1, end);
      if (end < 0 || (/>[^]*\n/.test(inner) && /=\s*$/.test(inner))) {
        const close = text.slice(i).search(/(?<!=)>/); // 「=>」は除く
        i = close < 0 ? n : i + close + 1;
        return endTag(i, { problem: `${ch} が閉じていない`, self: text[i - 2] === "/" });
      }
      quiet(i, end + 1, "string");
      return void (i = end + 1);
    }
    if (ch === "{") {
      stack.push({ kind: "bracket", mark: bracket(i++, ch) });
      return void (value = false);
    }
    const attribute = /=\s*$/.test(text.slice(Math.max(start, i - 20), i));
    if (ch === "<" && attribute) return openTag();
    if ("<;,()}]".includes(ch)) return endTag(start + text.slice(start, i).trimEnd().length, { problem: "> がない" });
    i++;
  }

  function inText() {
    const start = i;
    const frame = top();
    for (; i < n; i++) {
      const ch = text[i];
      if (ch === "{" || (ch === "<" && /[A-Za-z_$>/]/.test(text[i + 1] ?? ""))) break;
      if (ch === "}" || ch === ">") {
        const from = stack.findLastIndex((f) => f.kind !== "element") + 1;
        if (goBack(from)) return;
        if (ch === "}" && from) {
          quiet(start, i, "string");
          drop(stack.splice(from));
          return void (value = true);
        }
      } else if (")(][".includes(ch)) {
        if (ch === ")" && !frame.doubt && !text.slice(text.lastIndexOf("\n", i) + 1, i).trim() && match(TEXT_END, text, i)) {
          const sizes = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length]));
          frame.doubt = { at: i, frames: [...stack], sizes };
        }
        out.loose.push(bracket(i, ch));
      }
    }
    quiet(start, i, "string");
    if (i >= n) return;
    if (text[i] === "{") {
      stack.push({ kind: "bracket", mark: bracket(i++, "{") });
      value = false;
    } else if (text[i + 1] === "/") closeTag();
    else openTag();
  }

  function inTemplate() {
    const start = i;
    for (; i < n; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === "`") {
        quiet(start, ++i, "string");
        stack.pop();
        return void (value = true);
      } else if (text[i] === "$" && text[i + 1] === "{") {
        quiet(start, ++i, "string");
        stack.push({ kind: "bracket", mark: bracket(i++, "{") });
        return void (value = false);
      }
    }
    i = n;
    quiet(start, n, "string");
  }

  function inCode() {
    const ch = text[i];
    if (/\s/.test(ch)) return void i++;
    if (comment()) return;
    if (ch === '"' || ch === "'") {
      let end = i + 1;
      while (end < n && text[end] !== ch && text[end] !== "\n") end += text[end] === "\\" ? 2 : 1;
      end = Math.min(n, text[end] === ch ? end + 1 : end);
      quiet(i, end, "string");
      i = end;
      return void (value = true);
    }
    if (ch === "`") {
      stack.push({ kind: "template" });
      quiet(i, ++i, "string");
      return;
    }
    if (ch in CLOSER) {
      const condition = ch === "(" && /(?:^|[^.\w$])(?:if|while|for|with)(?:\s+await)?\s*$/.test(text.slice(Math.max(0, i - 20), i));
      stack.push({ kind: "bracket", mark: bracket(i++, ch), condition });
      return void (value = false);
    }
    if (")]}".includes(ch)) return closeBracket(ch);
    if (ch === "<") {
      if (/^<\/(?:[A-Za-z_$][\w$.:-]*\s*)?>/.test(text.slice(i, i + 80))) return closeTag();
      if (!value && isElement()) return openTag();
    }
    if (ch === "/" && value && text[i + 1] === ">") {
      // 式の途中に「/>」は現れない。属性の { が閉じていないとみなして、タグの読み取りに戻る
      const hit = stack.findLastIndex((f) => f.kind !== "bracket");
      if (stack[hit]?.kind === "tag") return drop(stack.splice(hit + 1));
    }
    if (ch === "/" && !value) {
      const regex = match(REGEX, text, i);
      if (regex) {
        quiet(i, i + regex.length, "string");
        i += regex.length;
        return void (value = true);
      }
    }
    const word = match(WORD, text, i);
    if (word) {
      value = !BEFORE_VALUE.has(word) || text[i - 1] === ".";
      return void (i += word.length);
    }
    if ((ch === "+" || ch === "-") && text[i + 1] === ch) return void (i += 2); // i++ < n
    if (ch !== "!" || !value || text[i + 1] === "=") value = false; // a!.b の「!」は値の続き
    i++;
  }

  for (;;) {
    while (i < n) {
      const kind = top()?.kind;
      if (kind === "tag") inTag();
      else if (kind === "element") inText();
      else if (kind === "template") inTemplate();
      else inCode();
    }
    if (!goBack(0)) break;
  }
  while (stack.length) {
    if (top().kind === "tag") endTag(n, { problem: "> がない" });
    else drop([stack.pop()]);
  }
  if (!elements && !(sure && out.tags.length)) return null;

  // 文字列・コメント・本文と、それ以外に分けた並び
  const segments = [];
  let at = 0;
  for (const q of out.quiet.sort((a, b) => a.start - b.start)) {
    if (q.start > at) segments.push({ start: at, end: q.start, quiet: "" });
    segments.push(q);
    at = q.end;
  }
  if (at < n) segments.push({ start: at, end: n, quiet: "" });
  out.tags.sort((a, b) => a.start - b.start);
  return { ...out, segments };
}
