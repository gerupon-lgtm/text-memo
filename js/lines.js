// 行の並べ替えと字下げ。下にぶら下がる行（字下げの深い行）は一緒に扱う

const blank = (line) => !line.trim();
/** 字下げの深さ。タブは4、全角空白は2として数える */
const depth = (line) => [.../^[\t \u3000]*/.exec(line)[0]].reduce((n, c) => n + (c === "\t" ? 4 : c === " " ? 1 : 2), 0);

/** 末尾の改行は行として数えない */
function split(text) {
  const tail = text.endsWith("\n") ? "\n" : "";
  return { lines: (tail ? text.slice(0, -1) : text).split("\n"), tail };
}

/** from行目から始まるまとまりの終わり（次の行番号）。間の空行は、続きがあるときだけ含める */
function childrenEnd(lines, from, base) {
  let end = from;
  for (let i = from; i < lines.length; i++) {
    if (blank(lines[i])) continue;
    if (depth(lines[i]) <= base) break;
    end = i + 1;
  }
  return end;
}

const offsetOf = (lines, index) => lines.slice(0, index).reduce((n, l) => n + l.length + 1, 0);

function locate(text, start, end) {
  const { lines, tail } = split(text);
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end; // 行頭で終わる選択は、その行を含めない
  const lineOf = (pos) => text.slice(0, pos).split("\n").length - 1;
  const first = lineOf(start);
  if (first >= lines.length) return null;
  let stop = Math.min(lineOf(last), lines.length - 1) + 1;
  const filled = lines.slice(first, stop).filter((l) => !blank(l));
  const base = filled.length ? Math.min(...filled.map(depth)) : null;
  if (base !== null) stop = Math.max(stop, childrenEnd(lines, stop, base));
  return { lines, tail, first, stop, base };
}

/** 動かす対象の文字範囲。対象がなければ null */
export function blockRange(text, start, end) {
  const at = locate(text, start, end);
  if (!at) return null;
  const from = offsetOf(at.lines, at.first);
  return { start: from, end: from + at.lines.slice(at.first, at.stop).join("\n").length };
}

/** direction: -1 で上、1 で下。同じ深さの隣のまとまりを飛び越える。動かせなければ null */
export function moveBlock(text, start, end, direction) {
  const at = locate(text, start, end);
  if (!at) return null;
  const { lines, tail, first, stop } = at;
  const base = at.base ?? 0;
  let next;
  let shift;
  if (direction < 0) {
    if (first === 0) return null;
    let top = first - 1;
    if (!blank(lines[top])) while (top > 0 && (blank(lines[top]) || depth(lines[top]) > base)) top--;
    if (blank(lines[top]) && top < first - 1) top++;
    next = [...lines.slice(0, top), ...lines.slice(first, stop), ...lines.slice(top, first), ...lines.slice(stop)];
    shift = -(offsetOf(lines, first) - offsetOf(lines, top));
  } else {
    if (stop >= lines.length) return null;
    // 浅い行に当たったら、その1行だけを越えて中へ入る（上へ動かすと元に戻る）
    const same = !blank(lines[stop]) && depth(lines[stop]) === base;
    const over = same ? childrenEnd(lines, stop + 1, base) : stop + 1;
    next = [...lines.slice(0, first), ...lines.slice(stop, over), ...lines.slice(first, stop), ...lines.slice(over)];
    shift = lines.slice(stop, over).reduce((n, l) => n + l.length + 1, 0);
  }
  const body = next.join("\n") + tail;
  return { text: body, start: start + shift, end: Math.min(end + shift, body.length) };
}

/** その文章で使われている字下げに合わせる。なければマークダウンは4文字、ほかは2文字 */
export function indentUnit(text, type) {
  if (/^\t/m.test(text)) return "\t";
  if (/^\u3000+\S/m.test(text)) return "\u3000";
  const widths = [...text.matchAll(/^( +)\S/gm)].map((m) => m[1].length);
  if (widths.length) return " ".repeat(Math.min(4, Math.max(2, widths.reduce((a, b) => Math.min(a, b)))));
  return " ".repeat(type === "md" ? 4 : 2);
}

/** direction: 1 で字下げ、-1 で戻す。変わらなければ null */
export function indentBlock(text, start, end, direction, unit) {
  const at = locate(text, start, end);
  if (!at) return null;
  const width = unit === "\t" ? 4 : unit === "\u3000" ? 2 : unit.length;
  let pos = 0;
  let [s, e] = [start, end];
  const next = at.lines.map((line, i) => {
    const from = pos;
    pos += line.length + 1;
    if (i < at.first || i >= at.stop || blank(line)) return line;
    const cut = direction < 0 ? new RegExp(`^(?:\\t|\\u3000| {1,${width}})`).exec(line)?.[0].length ?? 0 : 0;
    const move = (p) => (p < from ? 0 : direction > 0 ? unit.length : -Math.min(cut, p - from));
    s += move(start);
    e += move(end);
    return direction > 0 ? unit + line : line.slice(cut);
  });
  const body = next.join("\n") + at.tail;
  return body === text ? null : { text: body, start: s, end: e };
}
