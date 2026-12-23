import Papa from "../vendor/papaparse.js";

/** 文章 → {rows, delimiter, tail}。tail は末尾の改行の有無 */
export function parseCsv(text, ext) {
  const tail = text.endsWith("\n");
  const body = tail ? text.slice(0, -1) : text;
  let delimiter = ext === "tsv" ? "\t" : ",";
  if (ext !== "tsv") {
    const first = Papa.parse(body, { delimiter: ",", preview: 1 }).data[0] ?? [];
    if (first.length < 2) delimiter = Papa.parse(body, { preview: 10 }).meta.delimiter || ",";
  }
  const { data, errors } = Papa.parse(body, { delimiter, newline: "\n" });
  const broken = errors.some((e) => e.type === "Quotes");
  return { rows: data.length ? data : [[""]], delimiter, tail, broken };
}

export function formatCsv({ rows, delimiter, tail }) {
  return Papa.unparse(rows, { delimiter, newline: "\n" }) + (tail ? "\n" : "");
}

/** 0 → A、26 → AA */
export function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
