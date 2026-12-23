import { Store, ConflictError, newMemo, memoKey } from "./store.js";
import { History } from "./history.js";
import { SearchClient } from "./search-client.js";
import { ENCODINGS, encodingLabel, decode, encode, defaultExt, splitFileName, memoTitle, fileNameOf } from "./files.js";
import { parseCsv, formatCsv, columnName } from "./csv.js";
import { blockRange, moveBlock, indentBlock, indentUnit } from "./lines.js";
import { cancel, listChanges } from "./changes.js";
import { marked } from "../vendor/marked.js";
import DOMPurify from "../vendor/purify.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let storage;
try {
  storage = window.localStorage;
} catch {
  storage = { length: 0, key: () => null, getItem: () => null, removeItem() {}, setItem() { throw new Error("unavailable"); } };
}
const store = new Store(storage);
const searcher = new SearchClient();
const body = $("body");
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

let memo;            // 編集中のメモ
let history;
let mode = "text";   // text（文字のまま） / view（書式付き・表）
let dirty = false;
let blocked = false; // 競合の返事を待つ間は自動保存しない
let saveTimer;
let table = null;    // 表表示中のデータ {rows, delimiter, tail, stale, shown, cols}
let cell = null;     // 編集中のセル {r, c, input, before, rowBefore}
let arranging = false; // 整理中（行の並べ替え）
let lastDeleted = null;
const files = new Map(); // メモID → 開いた元ファイル {bytes, encoding, handle, modified}。画面を閉じるまで有効

/* ---------- お知らせ ---------- */
let toastTimer;
function toast(message, label, action) {
  const box = $("toast");
  box.firstElementChild.textContent = message;
  const button = box.lastElementChild;
  button.hidden = !label;
  button.textContent = label ?? "";
  button.onclick = () => { box.hidden = true; action?.(); };
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (box.hidden = true), label ? 8000 : 3500);
}

/** choices: [[表示, 値], …]。閉じただけなら null */
function ask(message, choices) {
  const dialog = $("ask");
  dialog.querySelector("p").textContent = message;
  return new Promise((resolve) => {
    let answer = null;
    dialog.querySelector("div").replaceChildren(
      ...choices.map(([label, value], i) =>
        el("button", { type: "button", textContent: label, className: i ? "" : "primary", onclick: () => { answer = value; dialog.close(); } })),
    );
    dialog.onclose = () => resolve(answer);
    dialog.showModal();
  });
}

/* ---------- 保存 ---------- */
function changed() {
  dirty = true;
  $("status").textContent = "";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
  updateButtons();
}

/** 表で直した内容を文章へ戻す */
function flushTable() {
  if (!table?.stale) return;
  memo.body = formatCsv(table);
  table.stale = false;
}

function saveNow({ force = false } = {}) {
  clearTimeout(saveTimer);
  if (!dirty || (blocked && !force)) return !dirty;
  flushTable();
  if (!memo.rev && !memo.body && !memo.name) {
    dirty = false;
    return true;
  }
  try {
    memo = store.save(memo, { force });
    dirty = false;
    $("alert").hidden = true;
    $("status").textContent = "保存済み";
    renderList();
    return true;
  } catch (error) {
    if (error instanceof ConflictError) resolveConflict(error.current);
    else {
      $("alert").firstElementChild.textContent = "端末に保存できていません。閉じる前にファイルへ保存するか、不要なメモを消してください";
      $("alert").hidden = false;
    }
    return false;
  }
}

async function resolveConflict(current) {
  if (blocked) return;
  blocked = true;
  const answer = await ask("このメモは別の画面でも変更されています。どうしますか？", [
    ["両方残す（こちらを別のメモにする）", "both"],
    ["この画面の内容で置き換える", "mine"],
    ["別の画面の内容を開く", "theirs"],
  ]);
  blocked = false;
  if (answer === "mine") saveNow({ force: true });
  else if (answer === "theirs") {
    dirty = false;
    show(store.get(current.id) ?? current);
  } else {
    // 閉じただけの時も、どちらも消えない側にする
    flushTable();
    const { id, rev, createdAt, updatedAt, ...rest } = memo;
    memo = newMemo({ ...rest, name: `${memoTitle(memo)}（別の版）` });
    $("name").value = memo.name;
    dirty = true;
    saveNow();
    store.setSettings({ last: memo.id });
    renderList();
  }
}

addEventListener("storage", (e) => {
  if (e.key !== null && !e.key.startsWith("textmemo:memo:")) return;
  if (e.key === memoKey(memo.id) && e.newValue !== null && !dirty) {
    const latest = store.get(memo.id);
    if (latest && latest.rev !== memo.rev) show(latest, { keepMode: true });
  }
  renderList();
});
document.addEventListener("visibilitychange", () => document.hidden && saveNow());
addEventListener("pagehide", () => saveNow());
addEventListener("beforeunload", (e) => {
  if (!saveNow()) e.preventDefault();
});

/* ---------- メモの切り替え ---------- */
function show(next, { keepMode = false } = {}) {
  setArranging(false);
  cell = null;
  table = null;
  memo = next;
  history = new History(memo.body);
  dirty = false;
  $("name").value = memo.name;
  $("status").textContent = "";
  if (!keepMode) mode = memo.type === "csv" && memo.body ? "view" : "text";
  store.setSettings({ last: memo.id });
  renderBody();
  body.scrollTop = 0;
  renderList();
  runSearch();
}

/** 保存できていない内容があるときは移動しない */
function leave() {
  commitCell();
  if (saveNow()) return true;
  if (!blocked) toast("保存できていないため、メモを切り替えられません");
  return false;
}

const toggleList = (on) => document.body.classList.toggle("show-list", on);

function renderList() {
  const memos = store.list();
  $("memos").replaceChildren(
    ...memos.map((m) => {
      const when = new Date(m.updatedAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const title = memoTitle(m);
      return el("li", { className: m.id === memo.id ? "current" : "" },
        el("button", { type: "button", className: "open", onclick: () => openMemo(m.id) },
          el("strong", { textContent: title }),
          el("small", { textContent: `${when}　${(m.ext || m.type).toUpperCase()}　${m.body.length.toLocaleString()}文字` })),
        Object.assign(el("button", { type: "button", className: "icon", textContent: "🗑", onclick: () => deleteMemo(m.id) }), { ariaLabel: `${title}を削除` }));
    }),
  );
  if (!memos.length) $("memos").append(el("li", { className: "empty", textContent: "まだメモはありません" }));
}

function openMemo(id) {
  if (id !== memo.id) {
    if (!leave()) return;
    const next = store.get(id);
    if (!next) return renderList();
    show(next);
  }
  toggleList(false);
}

function createMemo() {
  if (!leave()) return;
  show(newMemo());
  toggleList(false);
  body.focus();
}

function deleteMemo(id) {
  if (id === memo.id) {
    commitCell();
    flushTable();
    if (dirty) saveNow();
  }
  const target = store.get(id);
  if (!target) return;
  store.remove(id);
  lastDeleted = target;
  if (id === memo.id) {
    dirty = false;
    show(store.list()[0] ?? newMemo());
  } else renderList();
  toast(`「${memoTitle(target)}」を削除しました`, "元に戻す", () => {
    try {
      store.restore(lastDeleted);
      renderList();
    } catch {
      toast("元に戻せませんでした。空き容量が足りません");
    }
  });
}

/* ---------- 本文の表示 ---------- */
const hasView = () => memo.type !== "txt";

function renderBody() {
  if (!hasView()) mode = "text";
  const view = mode === "view";
  flushTable();
  table = null;
  if (view && memo.type === "csv") {
    const parsed = parseCsv(memo.body, memo.ext);
    if (parsed.broken) {
      mode = "text";
      toast("引用符（\"）の対応が崩れているため、表にできません。文字のまま表示します");
      return renderBody();
    }
    table = { ...parsed, stale: false, shown: 0, cols: 0 };
  }
  $("text-view").hidden = view;
  $("md-view").hidden = !(view && memo.type === "md");
  $("csv-view").hidden = !(view && memo.type === "csv");
  if (!view && body.value !== memo.body) body.value = memo.body;
  if (view && memo.type === "md") renderMarkdown();
  if (table) renderTable();
  $("mode").hidden = !hasView();
  $("arrange").hidden = view;
  if (view) setArranging(false);
  $("mode").textContent = view ? (memo.type === "csv" ? "文字で編集" : "編集") : memo.type === "csv" ? "表" : "表示";
  $("backdrop").replaceChildren();
  updateButtons();
}

function updateButtons() {
  const preview = mode === "view" && memo.type === "md";
  for (const id of ["undo", "arrange-undo"]) $(id).disabled = !history.canUndo;
  for (const id of ["redo", "arrange-redo"]) $(id).disabled = !history.canRedo;
  $("paste").disabled = preview;
}

function renderMarkdown() {
  const html = marked.parse(memo.body, { gfm: true, breaks: true });
  $("md-view").innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "button", "select", "textarea"], FORBID_ATTR: ["style", "class"], SANITIZE_NAMED_PROPS: true });
  for (const a of $("md-view").querySelectorAll("a[href]")) Object.assign(a, { target: "_blank", rel: "noopener noreferrer" });
}

$("mode").onclick = () => {
  commitCell();
  mode = mode === "view" ? "text" : "view";
  renderBody();
  runSearch();
};

/** 置換や貼り付けなど、アプリ側から本文を入れ替える */
function setBody(text, caret, { label, cancels, caretEnd } = {}) {
  history.push(text, caret ?? 0, { from: mode === "text" ? body.selectionStart : undefined, label, cancels });
  applyBody(text, caret, caretEnd);
}

function applyBody(text, caret, caretEnd = caret) {
  const scroll = body.scrollTop;
  if (table) table.stale = false;
  memo.body = text;
  if (mode === "view") {
    const { scrollTop, scrollLeft } = $("csv-view");
    renderBody();
    $("csv-view").scrollTo(scrollLeft, scrollTop);
  } else {
    body.value = text;
    body.scrollTop = scroll;
    if (caret !== undefined) body.setSelectionRange(caret, caretEnd);
  }
  changed();
  runSearch({ soon: true });
}

let converting = false; // 日本語の変換中は、間があいても1回分にまとめる
body.addEventListener("compositionstart", () => (converting = false));
body.addEventListener("compositionend", () => (converting = false));
body.addEventListener("input", (e) => {
  memo.body = body.value;
  history.push(memo.body, body.selectionEnd, { merge: true, join: converting, label: "入力" });
  converting = Boolean(e.isComposing);
  changed();
  if (arranging) markBlock();
  if (!$("search").hidden) {
    $("backdrop").replaceChildren();
    runSearch({ soon: true });
  }
});

function step(direction) {
  commitCell();
  const item = history[direction]();
  if (!item) return;
  applyBody(item.text, Math.min(item.caret, item.text.length));
  if (arranging) markBlock({ follow: true });
  else if (mode === "text") reveal(body.selectionStart, body.selectionStart);
}
body.addEventListener("beforeinput", (e) => {
  if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
    e.preventDefault();
    step(e.inputType === "historyUndo" ? "undo" : "redo");
  }
});

$("name").addEventListener("input", () => {
  memo.name = $("name").value.trim();
  changed();
});
$("name").addEventListener("keydown", (e) => e.key === "Enter" && !e.isComposing && body.focus());

/* ---------- 位置合わせ ---------- */
/** 入力欄と同じ組み方の裏面で位置を測り、見える所まで動かす。mark=true なら色を付ける */
function reveal(start, end, mark = false, className = "") {
  const back = $("backdrop");
  back.style.width = body.clientWidth + "px";
  const spot = el("mark", { className, textContent: body.value.slice(start, end) || "\u200b" });
  back.replaceChildren(body.value.slice(0, start), spot, body.value.slice(end) + "\u200b");
  const top = spot.offsetTop;
  if (top < body.scrollTop + 8 || top + spot.offsetHeight > body.scrollTop + body.clientHeight - 24)
    body.scrollTop = Math.max(0, top - body.clientHeight / 3);
  if (mark) syncBackdrop();
  else back.replaceChildren();
}
const syncBackdrop = () => ($("backdrop").style.transform = `translateY(${-body.scrollTop}px)`);
body.addEventListener("scroll", syncBackdrop, { passive: true });

/* ---------- 表 ---------- */
const PAGE = 300;

function renderTable() {
  table.cols = table.rows.reduce((n, r) => Math.max(n, r.length), 1);
  const head = el("tr", {}, el("th"));
  for (let c = 0; c < table.cols; c++) head.append(el("th", { textContent: columnName(c) }));
  $("csv-view").replaceChildren(
    el("table", {}, el("thead", {}, head), el("tbody")),
    el("button", { type: "button", className: "more", onclick: () => showRows(table.shown + PAGE) }),
  );
  table.shown = 0;
  showRows(PAGE);
}

function showRows(until) {
  const end = Math.min(until, table.rows.length);
  const part = document.createDocumentFragment();
  for (let r = table.shown; r < end; r++) {
    const tr = el("tr", {}, el("th", { textContent: r + 1 }));
    for (let c = 0; c < table.cols; c++) tr.append(el("td", { textContent: table.rows[r][c] ?? "" }));
    part.append(tr);
  }
  $("csv-view").querySelector("tbody").append(part);
  table.shown = Math.max(table.shown, end);
  const more = $("csv-view").querySelector(".more");
  more.hidden = table.shown >= table.rows.length;
  more.textContent = `続きを表示（残り${(table.rows.length - table.shown).toLocaleString()}行）`;
}

const cellAt = (r, c) => $("csv-view").querySelector("tbody").rows[r]?.cells[c + 1];

function editCell(r, c) {
  commitCell();
  if (r >= table.shown) showRows(r + 1);
  const td = cellAt(r, c);
  if (!td) return;
  const before = table.rows[r][c] ?? "";
  const input = el("textarea", { value: before, rows: 1 });
  input.setAttribute("aria-label", `${columnName(c)}列 ${r + 1}行`);
  cell = { r, c, input, before, rowBefore: [...table.rows[r]] };
  td.classList.remove("found");
  td.replaceChildren(input);
  const fit = () => { input.style.height = "auto"; input.style.height = input.scrollHeight + 4 + "px"; };
  input.oninput = () => {
    const row = table.rows[r];
    while (row.length <= c) row.push("");
    row[c] = input.value;
    table.stale = true;
    fit();
    changed();
  };
  input.onblur = () => document.hasFocus() && commitCell();
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); commitCell({ cancel: true }); }
    else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); move(r + 1, c); }
    else if (e.key === "Tab") {
      const to = c + (e.shiftKey ? -1 : 1);
      if (to >= 0 && to < table.cols) { e.preventDefault(); move(r, to); }
    }
  };
  const move = (r2, c2) => { commitCell(); if (table && r2 < table.rows.length) editCell(r2, c2); };
  input.focus();
  input.setSelectionRange(before.length, before.length);
  fit();
  td.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function commitCell({ cancel = false } = {}) {
  if (!cell) return;
  const { r, c, input, before, rowBefore } = cell;
  cell = null;
  if (cancel && input.value !== before) {
    table.rows[r] = rowBefore;
    table.stale = true;
    changed();
  }
  const td = input.closest("td");
  if (td) td.textContent = table.rows[r][c] ?? "";
  if (!cancel && input.value !== before) {
    flushTable();
    history.push(memo.body, 0, { label: "セル" });
    changed();
    runSearch({ soon: true });
  }
}

$("csv-view").addEventListener("click", (e) => {
  const td = e.target.closest("td");
  if (!td || td.querySelector("textarea")) return;
  if (String(getSelection())) return; // 文字を選んでいる最中は編集に入らない
  editCell(td.parentNode.sectionRowIndex, td.cellIndex - 1);
});

/* ---------- 選択・コピペ ---------- */
// ボタンを押しても、入力欄の選択とキーボードを保つ
for (const id of ["tools", "arrange-tools"]) $(id).addEventListener("mousedown", (e) => e.preventDefault());

$("undo").onclick = () => step("undo");
$("redo").onclick = () => step("redo");
$("select-all").onclick = () => {
  if (cell) return cell.input.select();
  if (mode === "view") return getSelection().selectAllChildren(memo.type === "md" ? $("md-view") : $("csv-view").querySelector("tbody"));
  body.focus();
  body.setSelectionRange(0, body.value.length);
};
$("copy").onclick = async () => {
  const input = cell?.input ?? (mode === "text" ? body : null);
  flushTable();
  let text = input ? input.value.slice(input.selectionStart, input.selectionEnd) : String(getSelection());
  const whole = !text;
  if (whole) text = input ? input.value : memo.body;
  if (!text) return toast("コピーする内容がありません");
  try {
    await navigator.clipboard.writeText(text);
    toast(whole ? (cell ? "セルをコピーしました" : "全文をコピーしました") : "コピーしました");
  } catch {
    toast("コピーできませんでした。文字を長押しして「コピー」を選んでください");
  }
};
$("paste").onclick = async () => {
  if (table && !cell) return toast("貼り付けるセルを先にタップしてください");
  const input = cell?.input ?? body;
  const { selectionStart: from, selectionEnd: to, value } = input;
  let text;
  try {
    text = (await navigator.clipboard.readText()).replace(/\r\n?/g, "\n");
  } catch {
    return toast("貼り付けが許可されませんでした。入力欄を長押しして「貼り付け」を選んでください");
  }
  if (!text) return toast("貼り付ける文字がありません");
  if (input.value !== value) return toast("途中で内容が変わりました。もう一度押してください");
  const next = value.slice(0, from) + text + value.slice(to);
  if (input === body) {
    setBody(next, from + text.length, { label: "貼り付け" });
    body.focus();
    reveal(from + text.length, from + text.length);
  } else if (input.isConnected) {
    input.value = next;
    input.dispatchEvent(new Event("input"));
  } else toast("セルの編集が終わっています。もう一度タップしてください");
};

/* ---------- 整理（行の並べ替え・字下げ） ---------- */
/** 整理中はキーボードを出さず、触った行を動かす対象にする */
function setArranging(on) {
  if (on === arranging) return;
  arranging = on;
  if (on) $("search-close").click();
  $("tools").hidden = on;
  $("arrange-tools").hidden = !on;
  body.blur(); // 変換中の文字を確定し、キーボードの出し入れを切り替える
  body.inputMode = on ? "none" : "";
  if (on) {
    body.focus({ preventScroll: true });
    markBlock({ follow: true });
  } else $("backdrop").replaceChildren();
}

const arranged = (action, direction) => {
  const range = [memo.body, body.selectionStart, body.selectionEnd, direction];
  return action === "move" ? moveBlock(...range) : indentBlock(...range, indentUnit(memo.body, memo.type));
};

/** 動かす対象に色を付け、使えないボタンを止める */
function markBlock({ follow = false } = {}) {
  if (!arranging) return;
  const range = blockRange(memo.body, body.selectionStart, body.selectionEnd);
  const scroll = body.scrollTop;
  if (range) reveal(range.start, range.end, true, "block");
  else $("backdrop").replaceChildren();
  if (!follow) body.scrollTop = scroll;
  syncBackdrop();
  for (const [id, action, direction] of ARRANGE) $(id).disabled = !arranged(action, direction);
}

function arrange(action, direction) {
  const result = arranged(action, direction);
  if (!result) return;
  history.push(result.text, result.start, { from: body.selectionStart, label: action === "move" ? "移動" : "字下げ" });
  applyBody(result.text, result.start, result.end);
  if (arranging) markBlock({ follow: true });
  else reveal(result.start, result.start);
}

const ARRANGE = [["move-up", "move", -1], ["move-down", "move", 1], ["outdent", "indent", -1], ["indent", "indent", 1]];
for (const [id, action, direction] of ARRANGE) $(id).onclick = () => arrange(action, direction);
$("arrange").onclick = () => setArranging(true);
$("arrange-done").onclick = () => setArranging(false);
$("arrange-undo").onclick = () => step("undo");
$("arrange-redo").onclick = () => step("redo");
document.addEventListener("selectionchange", () => arranging && markBlock());
body.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (arranging && e.key === "Escape") return setArranging(false);
  const direction = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (e.altKey && !e.ctrlKey && direction) { e.preventDefault(); arrange("move", direction); }
  if (e.ctrlKey && (e.key === "]" || e.key === "[")) { e.preventDefault(); arrange("indent", e.key === "]" ? 1 : -1); }
});

/* ---------- 変更の一覧 ---------- */
function openChanges() {
  commitCell();
  $("menu").close();
  const changes = listChanges(history.items.slice(0, history.at + 1));
  $("changes-note").textContent = changes.length
    ? "選んだ変更だけを取り消します。その後の変更は残ります。メモを切り替えるかアプリを閉じると、一覧は消えます。"
    : "このメモを開いてからの変更は、まだありません。";
  const PART = 30;
  const list = $("changes-list");
  list.replaceChildren();
  let shown = 0;
  const more = () => {
    const until = Math.min(shown + PART, changes.length);
    for (; shown < until; shown++) list.append(changeItem(changes, changes.length - 1 - shown));
    if (shown < changes.length) {
      const button = el("button", { type: "button", className: "more", textContent: `前の変更を表示（残り${changes.length - shown}件）`, onclick: () => { button.parentNode.remove(); more(); } });
      list.append(el("li", {}, button));
    }
  };
  more();
  $("changes").showModal();
  list.scrollTop = 0;
}

const snippet = (text) => {
  const flat = text.replace(/\n/g, "↵");
  return flat.trim() ? (flat.length > 80 ? flat.slice(0, 80) + "…" : flat) : `（空白${[...text].length}文字）`;
};

function changeItem(changes, index) {
  const { hunks, label, time, before, undone } = changes[index];
  const first = hunks[0];
  const line = before.slice(0, first.at).split("\n").length;
  const when = new Date(time).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  const places = hunks.length > 1 && label !== "移動" ? `　${hunks.length}か所` : "";
  const text = el("div");
  const row = (kind, name, value) => value && text.append(el("p", { className: kind }, el("b", { textContent: name }), snippet(value)));
  if (label === "移動") {
    const moved = hunks.find((h) => h.added) ?? first;
    row("", "動かした行", moved.added || moved.removed);
  } else {
    row("del", "消した", first.removed);
    row("ins", "足した", first.added);
  }
  const button = el("button", { type: "button", textContent: undone ? "取り消し済み" : "取り消す", disabled: undone, onclick: () => cancelChange(changes, index) });
  return el("li", {}, el("small", { textContent: `${when}　${label}　${line}行目${places}` }), text, button);
}

async function cancelChange(changes, index) {
  const result = cancel(changes, index);
  if (!result) {
    const removed = changes[index].hunks.map((h) => h.removed).filter(Boolean).join("\n");
    const copy = await ask("同じ場所が後から変わっているため、この変更だけを取り消せません。" + (removed ? "消した文字をコピーして、必要な所に貼り付けられます。" : "本文を直接直してください。"),
      removed ? [["消した文字をコピー", true], ["閉じる", null]] : [["閉じる", null]]);
    if (!copy) return;
    try {
      await navigator.clipboard.writeText(removed);
      $("changes").close();
      toast("消した文字をコピーしました");
    } catch {
      toast("コピーできませんでした");
    }
    return;
  }
  $("changes").close();
  setBody(result.text, result.start, { label: "取り消し", cancels: changes[index].item, caretEnd: result.end });
  if (arranging) markBlock({ follow: true });
  else if (mode === "text") reveal(result.start, result.end, true);
  toast("この変更だけを取り消しました", "元に戻す", () => step("undo"));
}

$("changes-open").onclick = openChanges;
$("changes-close").onclick = () => $("changes").close();

/* ---------- 文字の大きさ ---------- */
let size = 18;
function setSize(value, { keep = true } = {}) {
  const ratio = body.scrollHeight ? body.scrollTop / body.scrollHeight : 0;
  size = Math.min(48, Math.max(10, value));
  document.documentElement.style.setProperty("--size", size + "px");
  body.scrollTop = ratio * body.scrollHeight;
  $("backdrop").replaceChildren();
  if (arranging) markBlock();
  if (keep) store.setSettings({ size: Math.round(size) });
}
$("smaller").onclick = () => setSize(Math.round(size) - 2);
$("larger").onclick = () => setSize(Math.round(size) + 2);

let pinch = null;
const distance = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
$("stage").addEventListener("touchstart", (e) => {
  if (e.touches.length === 2) pinch = { from: distance(e.touches), size };
}, { passive: true });
$("stage").addEventListener("touchmove", (e) => {
  if (!pinch || e.touches.length !== 2) return;
  if (e.cancelable) e.preventDefault();
  setSize((pinch.size * distance(e.touches)) / pinch.from, { keep: false });
}, { passive: false });
for (const type of ["touchend", "touchcancel"])
  $("stage").addEventListener(type, (e) => {
    if (pinch && e.touches.length < 2) { pinch = null; setSize(Math.round(size)); }
  });
$("stage").addEventListener("gesturestart", (e) => e.preventDefault());
$("stage").addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setSize(size - Math.sign(e.deltaY));
}, { passive: false });

/* ---------- 検索・置換 ---------- */
let found = { matches: [], total: 0 };
let current = -1;
let searchTimer;
let searchTurn = 0;

const query = () => ({
  pattern: $("find").value,
  regex: $("regex").ariaPressed === "true",
  caseSensitive: $("case").ariaPressed === "true",
});
const sources = () => (table ? table.rows.flat() : [memo.body]);

function openSearch() {
  setArranging(false);
  if (mode === "view" && memo.type === "md") $("mode").click(); // 書式付き表示では置換できないので編集へ
  const picked = mode === "text" ? body.value.slice(body.selectionStart, body.selectionEnd) : "";
  $("search").hidden = false;
  if (picked && !picked.includes("\n") && $("regex").ariaPressed !== "true") $("find").value = picked;
  $("find").focus();
  $("find").select();
  runSearch();
}

function clearMarks() {
  $("backdrop").replaceChildren();
  for (const td of $("csv-view").querySelectorAll(".found")) td.classList.remove("found");
}

$("search-close").onclick = () => {
  $("search").hidden = true;
  searchTurn++;
  clearMarks();
};

/** stay=true は、いまの位置から近い一致を選び直すだけで移動しない */
async function runSearch({ soon = false, from } = {}) {
  clearTimeout(searchTimer);
  const turn = ++searchTurn;
  if ($("search").hidden) return;
  if (soon) {
    await new Promise((r) => (searchTimer = setTimeout(r, 200)));
    if (turn !== searchTurn) return;
  }
  const q = query();
  current = -1;
  found = { matches: [], total: 0 };
  clearMarks();
  if (!q.pattern || (mode === "view" && memo.type === "md")) return renderHits(q.pattern ? "編集に切り替えると検索できます" : "");
  try {
    const result = await searcher.run({ op: "find", texts: sources(), query: q });
    if (turn !== searchTurn) return;
    found = result;
    const at = from ?? { i: 0, start: mode === "text" ? body.selectionStart : 0 };
    const near = found.matches.findIndex((m) => m.i > at.i || (m.i === at.i && m.start >= at.start));
    if (found.matches.length && !soon) goTo(Math.max(near, 0));
    else current = near - 1;
    renderHits();
  } catch (error) {
    if (turn === searchTurn && error.message !== "cancelled") renderHits(searchError(error));
  }
}

const searchError = ({ message }) =>
  ({
    syntax: "正規表現の書き方に誤りがあります",
    timeout: "時間がかかりすぎるため中止しました。検索文字を見直してください",
  })[message] ?? "検索できませんでした。もう一度お試しください";

/** 表のとき、通し番号を行と列に直す */
function cellOf(index) {
  for (let r = 0; r < table.rows.length; r++) {
    if (index < table.rows[r].length) return { r, c: index };
    index -= table.rows[r].length;
  }
}

function goTo(index) {
  if (!found.matches.length) return;
  current = (index + found.matches.length) % found.matches.length;
  const m = found.matches[current];
  clearMarks();
  if (table) {
    const { r, c } = cellOf(m.i);
    if (r >= table.shown) showRows(r + 50);
    const td = cellAt(r, c);
    td.classList.add("found");
    td.scrollIntoView({ block: "center", inline: "nearest" });
  } else {
    body.setSelectionRange(m.start, m.end);
    reveal(m.start, m.end, true);
  }
  renderCount();
}

function renderCount(message) {
  const n = found.total.toLocaleString();
  $("count").textContent = message ?? ($("find").value ? (found.total ? `${current >= 0 ? current + 1 : "–"} / ${n}件` : "0件") : "");
}

function renderHits(message) {
  renderCount(message);
  for (const id of ["prev", "next", "replace-one", "replace-all"]) $(id).disabled = !found.total;
  const list = $("hits");
  if (list.hidden) return;
  const LIMIT = 200;
  const texts = sources();
  let line = 1;
  let seen = 0;
  const items = found.matches.slice(0, LIMIT).map((m, index) => {
    const text = texts[m.i];
    let place;
    if (table) {
      const { r, c } = cellOf(m.i);
      place = `${r + 1}行${columnName(c)}列`;
    } else {
      for (; seen < m.start; seen++) if (text[seen] === "\n") line++;
      place = `${line}行`;
    }
    const lineStart = m.start ? text.lastIndexOf("\n", m.start - 1) + 1 : 0;
    const lineEnd = text.indexOf("\n", m.end);
    const before = text.slice(Math.max(lineStart, m.start - 12), m.start);
    const after = text.slice(m.end, Math.min(lineEnd < 0 ? text.length : lineEnd, m.end + 40));
    return el("li", {}, el("button", { type: "button", onclick: () => goTo(index) },
      el("small", { textContent: place }), before, el("mark", { textContent: text.slice(m.start, m.end).slice(0, 60).replace(/\n/g, "↵") }), after));
  });
  if (found.total > LIMIT) items.push(el("li", { textContent: `一覧は先頭の${LIMIT}件までです。続きは「次へ」で移動できます` }));
  list.replaceChildren(...items);
}

async function replaceMatches(only) {
  commitCell();
  const before = (flushTable(), memo.body);
  const id = memo.id;
  const q = query();
  clearTimeout(searchTimer);
  const turn = ++searchTurn;
  let result;
  try {
    result = await searcher.run({ op: "replace", texts: sources(), query: q, replacement: $("replace").value, only });
  } catch (error) {
    if (error.message !== "cancelled") renderCount(searchError(error));
    return;
  }
  if (memo.id !== id || memo.body !== before || dirtyTable()) return toast("途中で内容が変わったため、置換しませんでした");
  if (turn !== searchTurn || !result.count) return runSearch();
  let text = result.texts[0];
  if (table) {
    let n = 0;
    text = formatCsv({ ...table, rows: table.rows.map((row) => row.map(() => result.texts[n++])) });
  }
  setBody(text, table ? undefined : only ? result.caret : Math.min(body.selectionStart, text.length), { label: "置換" });
  // 1件ずつのときは、置き換えた文字の後ろから次を探す
  runSearch({ from: only ? { i: only.i, start: result.caret } : undefined });
  if (!only) toast(`${result.count.toLocaleString()}件を置き換えました`, "元に戻す", () => step("undo"));
}
const dirtyTable = () => Boolean(table?.stale);

$("search-open").onclick = openSearch;
$("find").oninput = () => runSearch({ soon: true });
$("find").onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter") { e.preventDefault(); goTo(current + (e.shiftKey ? -1 : 1)); }
};
$("search").onkeydown = (e) => {
  if (e.key === "Escape" && !e.isComposing) { $("search-close").click(); if (mode === "text") body.focus(); }
};
for (const id of ["regex", "case"])
  $(id).onclick = () => {
    $(id).ariaPressed = String($(id).ariaPressed !== "true");
    store.setSettings({ [id]: $(id).ariaPressed === "true" });
    runSearch();
  };
$("prev").onclick = () => goTo(current < 0 ? -1 : current - 1);
$("next").onclick = () => goTo(current + 1);
$("replace-one").onclick = () => (current < 0 ? goTo(0) : replaceMatches(found.matches[current]));
$("replace-all").onclick = () => replaceMatches();
$("hits-toggle").onclick = () => {
  const open = $("hits").hidden;
  $("hits").hidden = !open;
  $("hits-toggle").ariaExpanded = String(open);
  renderHits();
};

/* ---------- ファイル ---------- */
async function importFile(file, handle) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { text, eol, encoding } = decode(bytes);
  if (text.includes("\0")) return toast(`「${file.name}」は文字のファイルではないため、開けません`);
  if (!leave()) return;
  const next = newMemo({ ...splitFileName(file.name), eol, body: text });
  files.set(next.id, { bytes, encoding, handle, modified: file.lastModified });
  show(next);
  dirty = true;
  saveNow();
  toggleList(false);
  toast(`${encodingLabel(encoding)}として開きました`);
}

$("open").onclick = async () => {
  if (!window.showOpenFilePicker) return $("file").click();
  let handles;
  try {
    handles = await showOpenFilePicker({ multiple: true });
  } catch (error) {
    if (error.name !== "AbortError") $("file").click();
    return;
  }
  for (const handle of handles) await importFile(await handle.getFile(), handle).catch(() => toast("ファイルを開けませんでした"));
};
$("file").onchange = async () => {
  for (const file of [...$("file").files]) await importFile(file).catch(() => toast("ファイルを開けませんでした"));
  $("file").value = "";
};
addEventListener("dragover", (e) => e.dataTransfer?.types.includes("Files") && e.preventDefault());
addEventListener("drop", async (e) => {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  for (const file of [...e.dataTransfer.files]) await importFile(file).catch(() => toast("ファイルを開けませんでした"));
});

const fileBytes = () => {
  commitCell();
  flushTable();
  return encode({ text: memo.body, type: memo.type, eol: memo.eol });
};

async function writeTo(handle, bytes) {
  const stream = await handle.createWritable();
  await stream.write(bytes);
  await stream.close();
  files.set(memo.id, { bytes: null, encoding: "utf-8", handle, modified: (await handle.getFile()).lastModified });
  toast(`「${handle.name}」に保存しました`);
}

$("save-as").onclick = async () => {
  $("menu").close();
  const bytes = fileBytes();
  const name = fileNameOf(memo);
  if (window.showSaveFilePicker) {
    try {
      return await writeTo(await showSaveFilePicker({ suggestedName: name }), bytes);
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: { md: "text/markdown", csv: "text/csv" }[memo.type] ?? "text/plain" }));
  const link = el("a", { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(`「${name}」として書き出しました`);
};
$("alert-save").onclick = () => $("save-as").click();

$("overwrite").onclick = async () => {
  $("menu").close();
  const source = files.get(memo.id);
  const bytes = fileBytes();
  try {
    const notes = [];
    if (source.encoding !== "utf-8") notes.push(`元の文字コードは${encodingLabel(source.encoding)}ですが、UTF-8に変わります。`);
    if ((await source.handle.getFile()).lastModified !== source.modified) notes.push("開いた後に、ほかのアプリでこのファイルが変更されています。");
    if (notes.length && !(await ask(`${notes.join("")}「${source.handle.name}」に上書きしますか？`, [["上書きする", true], ["やめる", null]]))) return;
    await writeTo(source.handle, bytes);
  } catch {
    toast("上書きできませんでした。「ファイルに保存」を使ってください");
  }
};

$("menu-open").onclick = () => {
  commitCell();
  const source = files.get(memo.id);
  $("type").value = memo.type;
  $("overwrite").hidden = !source?.handle?.createWritable;
  $("encoding-row").hidden = !source?.bytes;
  if (source) $("encoding").value = source.encoding;
  $("menu").showModal();
};
$("menu-close").onclick = () => $("menu").close();
$("type").onchange = () => {
  flushTable();
  table = null;
  memo.type = $("type").value;
  memo.ext = defaultExt[memo.type];
  mode = memo.type === "txt" ? "text" : "view";
  renderBody();
  changed();
  runSearch();
};
$("encoding").append(...ENCODINGS.map(([value, textContent]) => el("option", { value, textContent })));
$("encoding").onchange = () => {
  const source = files.get(memo.id);
  const { text, eol, encoding } = decode(source.bytes, $("encoding").value);
  source.encoding = encoding;
  memo.eol = eol;
  $("menu").close();
  setBody(text, 0, { label: "読み直し" });
  toast(`${encodingLabel(encoding)}で読み直しました`, "元に戻す", () => step("undo"));
};

/* ---------- 起動 ---------- */
$("new").onclick = createMemo;
$("list-open").onclick = () => { commitCell(); saveNow(); renderList(); toggleList(true); };
$("list-close").onclick = () => toggleList(false);

addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector("dialog[open]")) return;
  const key = e.key.toLowerCase();
  if (key === "f") { e.preventDefault(); openSearch(); }
  if (key === "s") { e.preventDefault(); (files.get(memo.id)?.handle ? $("overwrite") : $("save-as")).click(); }
  if ((key === "z" || key === "y") && (e.target === body || e.target === document.body)) {
    e.preventDefault();
    step(key === "y" || e.shiftKey ? "redo" : "undo");
  }
});

// キーボードが出ても、下のボタンが隠れないようにする
const viewport = window.visualViewport;
function fitViewport() {
  if (viewport.scale > 1.01) return;
  $("app").style.top = viewport.offsetTop + "px";
  document.documentElement.style.setProperty("--app-height", viewport.height + "px");
}
if (viewport) {
  viewport.addEventListener("resize", fitViewport);
  viewport.addEventListener("scroll", fitViewport);
  fitViewport();
}
// iPhoneは小さい文字の入力欄を触ると画面ごと拡大するため、それを止める
if (isIOS) document.querySelector("meta[name=viewport]").content += ", maximum-scale=1";

const settings = store.settings();
setSize(settings.size ?? 18, { keep: false });
$("regex").ariaPressed = String(settings.regex ?? false);
$("case").ariaPressed = String(settings.case ?? false);
show((settings.last && store.get(settings.last)) || newMemo());

if ("serviceWorker" in navigator && (location.hostname !== "localhost" || location.search.includes("sw"))) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register("sw.js").then((registration) => {
    const offer = (worker) => worker && navigator.serviceWorker.controller && toast("新しい版があります", "更新", () => worker.postMessage("update"));
    offer(registration.waiting);
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      worker.addEventListener("statechange", () => worker.state === "installed" && offer(worker));
    });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && saveNow()) location.reload();
  });
}
if (matchMedia("(display-mode: standalone)").matches) navigator.storage?.persist?.().catch(() => {});
