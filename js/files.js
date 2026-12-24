// ファイルの中身と、アプリ内の文章との変換

import { languageOf } from "./code.js";

/** 読み込みで選べる文字コード */
export const ENCODINGS = [
  ["utf-8", "UTF-8"],
  ["shift_jis", "Shift_JIS"],
  ["euc-jp", "EUC-JP"],
  ["utf-16le", "UTF-16"],
];

/** 保存で使う文字コード。下の2つは、その形式のファイルを開いたときだけ選択肢に出す */
export const SAVE_ENCODINGS = [
  ["utf-8", "UTF-8"],
  ["utf-8-bom", "UTF-8（BOM付き）"],
  ["shift_jis", "Shift_JIS"],
  ["euc-jp", "EUC-JP"],
  ["utf-16le", "UTF-16"],
];

export const encodingLabel = (id) => SAVE_ENCODINGS.find(([v]) => v === id)?.[1] ?? id;

/** encoding を省くと自動判別。format は保存するときに元の形へ戻すための形式（ascii は英数字だけのファイル） */
export function decode(bytes, encoding) {
  if (!encoding) encoding = detect(bytes);
  const raw = new TextDecoder(encoding).decode(bytes);
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return {
    encoding,
    format: encoding !== "utf-8" ? encoding : bom ? "utf-8-bom" : isAscii(raw) ? "ascii" : "utf-8",
    eol: raw.includes("\r\n") ? "\r\n" : "\n",
    text: raw.replace(/\r\n?/g, "\n"),
  };
}

const isAscii = (text) => /^[\x00-\x7f]*$/.test(text);

function detect(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return "utf-8";
  } catch {
    return "shift_jis";
  }
}

/** 種類ごとの標準。Windowsのバッチなどは、日本語版Windowsの標準に合わせる */
function defaultFormat({ type, ext }) {
  const lang = type === "code" ? languageOf(ext) : null;
  if (lang === "dos" || lang === "vbscript" || lang === "vbnet") return { enc: "shift_jis", eol: "\r\n" };
  // Excelと、Windows標準のPowerShellは、目印（BOM）がないと日本語を文字化けさせる
  if (type === "csv" || lang === "powershell") return { enc: "utf-8-bom", eol: "\n" };
  return { enc: "utf-8", eol: "\n" };
}

/** 保存するときの {enc, eol}。選ばれていなければ、開いたときの形式か、種類ごとの標準 */
export function saveFormat(memo) {
  const standard = defaultFormat(memo);
  let enc = memo.enc || standard.enc;
  if (enc === "ascii") enc = standard.enc === "utf-8-bom" && isAscii(memo.body) ? "utf-8" : standard.enc;
  return { enc, eol: memo.eol || standard.eol };
}

const tables = {};
/** ブラウザの読み取り機能から、文字 → バイト列の逆引き表を作る */
function tableFor(encoding) {
  if (tables[encoding]) return tables[encoding];
  const decoder = new TextDecoder(encoding, { fatal: true });
  const table = new Map();
  const add = (...bytes) => {
    try {
      const text = decoder.decode(Uint8Array.from(bytes));
      if ([...text].length === 1 && !table.has(text)) table.set(text, bytes);
    } catch {
      decoder.decode(); // 途中の状態を残さない
    }
  };
  for (let a = 0; a < 0x100; a++) {
    if (a < 0x80 || encoding === "shift_jis") add(a);
    // 0xED・0xEE は重複した領域で、Windowsは書き出しに使わない
    if (a <= 0x80 || a === 0xff || (encoding === "shift_jis" && (a === 0xed || a === 0xee))) continue;
    // EUC-JPの0x8Eは半角カナ専用
    const [from, to] = encoding !== "euc-jp" ? [0x40, 0xfc] : a === 0x8e ? [0xa1, 0xdf] : [0xa1, 0xfe];
    for (let b = from; b <= to; b++) add(a, b);
  }
  return (tables[encoding] = table);
}

/** Shift_JISなどにない文字を、見た目が同じ文字に置きかえる組。Macやスマホで打った「〜」など */
const ALIKE = { "\u301c": "～", "\u2212": "－", "\u2014": "―", "\u2016": "∥", "\u00a5": "\\", "\u203e": "~", "\u00a0": " ", "\u2022": "・", "\u00a2": "￠", "\u00a3": "￡", "\u00ac": "￢" };

/** 文章 → {bytes, missing}。missing は、その文字コードで書けない文字（重複なし）。substitute=true なら置きかえて書く */
export function encode(text, { enc, eol }, { substitute = false } = {}) {
  const body = eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
  if (enc === "utf-8" || enc === "utf-8-bom") return { bytes: new TextEncoder().encode((enc === "utf-8-bom" ? "\ufeff" : "") + body), missing: [] };
  if (enc === "utf-16le") {
    const view = new DataView(new ArrayBuffer(body.length * 2 + 2));
    view.setUint16(0, 0xfeff, true);
    for (let i = 0; i < body.length; i++) view.setUint16(i * 2 + 2, body.charCodeAt(i), true);
    return { bytes: new Uint8Array(view.buffer), missing: [] };
  }
  const table = tableFor(enc);
  const bytes = [];
  const missing = new Set();
  // Macのファイルなどで「か」と「゛」に分かれている文字は、1文字にまとめる
  for (const char of body.replace(/.[\u3099\u309a]/gu, (c) => c.normalize("NFC"))) {
    let code = table.get(char);
    if (!code) {
      missing.add(char);
      if (!substitute) continue;
      code = table.get(ALIKE[char]) ?? (/[\u200b-\u200d\ufe00-\ufe0f]/.test(char) ? [] : [0x3f]);
    }
    for (const byte of code) bytes.push(byte);
  }
  return { bytes: Uint8Array.from(bytes), missing: [...missing] };
}

export const hasAlike = (char) => char in ALIKE;

export const defaultExt = { txt: "txt", md: "md", csv: "csv", code: "js" };

export function splitFileName(fileName) {
  const m = /^(.+)\.([^.]+)$/.exec(fileName);
  const name = m ? m[1] : fileName;
  const ext = m ? m[2].toLowerCase() : "txt";
  const type = ["md", "markdown"].includes(ext) ? "md" : ["csv", "tsv"].includes(ext) ? "csv" : languageOf(ext) ? "code" : "txt";
  return { name, ext, type };
}

export function memoTitle({ name, body }) {
  if (name) return name;
  const line = body.split("\n", 50).find((l) => l.trim());
  return line ? line.trim().replace(/^#+\s*/, "").slice(0, 40) : "無題";
}

export function fileNameOf(memo) {
  const base = memoTitle(memo).replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "_");
  return `${base}.${memo.ext || defaultExt[memo.type]}`;
}
