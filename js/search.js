// 検索・置換の計算だけを行う（画面にも端末の機能にも触れない）

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** query: {pattern, regex, caseSensitive} → RegExp。書き方の誤りは SyntaxError になる */
export function buildRegex({ pattern, regex, caseSensitive }) {
  const source = regex ? pattern : escapeRegex(pattern);
  const flags = "gm" + (caseSensitive ? "" : "i");
  try {
    return new RegExp(source, flags + "u"); // 絵文字などを1文字として扱う
  } catch {
    return new RegExp(source, flags); // u付きでは誤りになる書き方（\- など）も受け入れる
  }
}

/** 置換文字の $1 や \n を展開する。args は String.replace の関数に渡る引数 */
function expand(template, args) {
  const named = typeof args.at(-1) === "object" ? args.at(-1) : undefined;
  const groups = args.slice(1, args.findIndex((a, i) => i > 0 && typeof a === "number"));
  return template.replace(/\\([nt\\])|\$(\$|&|\d{1,2}|<[^>]*>)/g, (token, esc, ref) => {
    if (esc) return { n: "\n", t: "\t", "\\": "\\" }[esc];
    if (ref === "$") return "$";
    if (ref === "&") return args[0];
    if (ref[0] === "<") return named ? (named[ref.slice(1, -1)] ?? "") : token;
    const two = Number(ref);
    if (two >= 1 && two <= groups.length) return groups[two - 1] ?? "";
    const one = Number(ref[0]);
    if (ref.length === 2 && one >= 1 && one <= groups.length) return (groups[one - 1] ?? "") + ref[1];
    return token;
  });
}

/** texts の各文字列から一致箇所を集める。total は全件数、matches は limit 件まで */
export function findAll(texts, query, limit = 5000) {
  const matches = [];
  let total = 0;
  if (!query.pattern) return { matches, total };
  const re = buildRegex(query);
  texts.forEach((text, i) => {
    for (const m of text.matchAll(re)) {
      total++;
      if (matches.length < limit) matches.push({ i, start: m.index, end: m.index + m[0].length });
    }
  });
  return { matches, total };
}

/** only を渡すと、その1か所だけを置換する */
export function replaceIn(texts, query, replacement, only) {
  let count = 0;
  let caret = 0;
  if (!query.pattern) return { texts, count, caret };
  const re = buildRegex(query);
  const next = texts.map((text, i) => {
    if (only && only.i !== i) return text;
    return text.replace(re, (...args) => {
      const offset = args.find((a, n) => n > 0 && typeof a === "number");
      if (only && offset !== only.start) return args[0];
      const value = query.regex ? expand(replacement, args) : replacement;
      count++;
      caret = offset + value.length;
      return value;
    });
  });
  return { texts: next, count, caret };
}
