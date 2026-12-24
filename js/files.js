// ファイルの中身と、アプリ内の文章との変換

import { languageOf } from "./code.js";

export const ENCODINGS = [
  ["utf-8", "UTF-8"],
  ["shift_jis", "Shift_JIS"],
  ["euc-jp", "EUC-JP"],
  ["utf-16le", "UTF-16"],
];

export const encodingLabel = (id) => ENCODINGS.find(([v]) => v === id)?.[1] ?? id;

/** encoding を省くと自動判別 */
export function decode(bytes, encoding) {
  if (!encoding) encoding = detect(bytes);
  const raw = new TextDecoder(encoding).decode(bytes);
  return {
    encoding,
    eol: raw.includes("\r\n") ? "\r\n" : "\n",
    text: raw.replace(/\r\n?/g, "\n"),
  };
}

function detect(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return "utf-8";
  } catch {
    return "shift_jis";
  }
}

/** Excelと、Windows標準のPowerShellは、目印（BOM）がないと日本語を文字化けさせる */
const needsBom = (type, ext) => type === "csv" || /^ps[md]?1$/.test(ext);

export function encode({ text, type, eol, ext }) {
  const body = eol === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
  return new TextEncoder().encode((needsBom(type, ext) ? "\ufeff" : "") + body);
}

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
