// 変更の一覧と、途中の変更だけの取り消し。
// 差分 hunk: {at, removed, added}。at は変更前の文章での位置で、小さい順に並ぶ

const tokens = (text) => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

function trim(at, removed, added, out) {
  if (removed === added) return;
  const max = Math.min(removed.length, added.length);
  let head = 0;
  while (head < max && removed[head] === added[head]) head++;
  let tail = 0;
  while (tail < max - head && removed[removed.length - 1 - tail] === added[added.length - 1 - tail]) tail++;
  // 絵文字などの途中で切らない
  if (head && /[\ud800-\udbff]/.test(removed[head - 1] ?? "")) head--;
  if (tail && /[\udc00-\udfff]/.test(removed[removed.length - tail])) tail--;
  out.push({ at: at + head, removed: removed.slice(head, removed.length - tail), added: added.slice(head, added.length - tail) });
}

export function diff(before, after) {
  const a = tokens(before);
  const b = tokens(after);
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let end = 0;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  let at = 0;
  for (let i = 0; i < top; i++) at += a[i].length;
  const x = a.slice(top, a.length - end);
  const y = b.slice(top, b.length - end);
  const out = [];
  // 行数が同じ部分は、行ごとに比べて細かく分ける
  const block = (p, q) => {
    if (p.length === q.length) for (let i = 0; i < p.length; at += p[i++].length) trim(at, p[i], q[i], out);
    else {
      trim(at, p.join(""), q.join(""), out);
      at += p.join("").length;
    }
  };
  if (x.length * y.length > 4e6 || !x.length || !y.length) {
    block(x, y);
    return out;
  }
  // 共通する行をできるだけ多く残す（最長共通部分列）
  const w = y.length + 1;
  const len = new Uint16Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  let [i, j, p, q] = [0, 0, 0, 0];
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      block(x.slice(p, i), y.slice(q, j));
      at += x[i].length;
      p = ++i;
      q = ++j;
    } else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++;
    else j++;
  }
  block(x.slice(p), y.slice(q));
  return out;
}

/** その行が後の変更で移動しただけなら、移動先の位置を返す */
function relocate(before, after, start, end) {
  const from = before.lastIndexOf("\n", start - 1) + 1;
  const stop = before.indexOf("\n", end);
  const line = `\n${before.slice(from, stop < 0 ? before.length : stop)}\n`;
  if (!line.trim()) return null;
  const all = `\n${after}\n`;
  const hit = all.indexOf(line);
  if (hit < 0 || all.indexOf(line, hit + 1) >= 0) return null;
  return hit + (start - from);
}

/** 変更前の [start, end) が、変更後にどこへ動いたか。書き換わっていれば null */
function follow({ before, after, hunks }, start, end) {
  let shift = 0;
  for (const h of hunks) {
    const stop = h.at + h.removed.length;
    const samePoint = start === end && h.added && h.at <= start && start <= stop;
    if (!samePoint && stop <= start) shift += h.added.length - h.removed.length;
    else if (samePoint || h.at < end) return relocate(before, after, start, end);
  }
  return start + shift;
}

/** changes[index] だけを取り消した文章。後の変更と重なっていれば null */
export function cancel(changes, index) {
  const target = changes[index];
  let text = changes.at(-1).after;
  let grown = 0;
  const parts = [];
  for (const h of target.hunks) {
    let start = h.at + grown;
    grown += h.added.length - h.removed.length;
    for (const later of changes.slice(index + 1)) {
      start = follow(later, start, start + h.added.length);
      if (start === null) return null;
    }
    if (text.slice(start, start + h.added.length) !== h.added) return null;
    parts.push({ start, end: start + h.added.length, removed: h.removed });
  }
  parts.sort((a, b) => a.start - b.start || a.end - b.end);
  if (parts.some((p, i) => i && p.start < parts[i - 1].end)) return null;
  for (const p of [...parts].reverse()) text = text.slice(0, p.start) + p.removed + text.slice(p.end);
  return { text, start: parts[0].start, end: parts[0].start + parts[0].removed.length };
}

const cache = new WeakMap();
function hunksOf(previous, item) {
  const hit = cache.get(item);
  if (hit?.before === previous.text) return hit.hunks;
  const hunks = diff(previous.text, item.text);
  cache.set(item, { before: previous.text, hunks });
  return hunks;
}

/** 履歴を古い順の変更に直す。間をあけずに続けて打った（消した）文字は1件にまとめる */
export function listChanges(items, gap = 5000) {
  const undone = (item) => items.some((i) => i.cancels === item && !undone(i));
  const changes = [];
  for (let i = 1; i < items.length; i++) {
    const item = items[i];
    const hunks = hunksOf(items[i - 1], item);
    const next = { before: items[i - 1].text, after: item.text, hunks, item, label: item.label, time: item.time, undone: undone(item) };
    const last = changes.at(-1);
    if (last?.label === "入力" && item.label === "入力" && item.time - last.time < gap && !last.undone && !next.undone && last.hunks.length === 1 && hunks.length === 1) {
      const [p] = last.hunks;
      const [h] = hunks;
      const stop = h.at + h.removed.length;
      // 直前に打った所の末尾で続きを打った、または直前に消した所の隣を続けて消した
      const goesOn = p.added ? h.added && stop === p.at + p.added.length && h.at >= p.at : !h.added && (stop === p.at || h.at === p.at);
      const net = goesOn ? diff(last.before, item.text) : [];
      const kind = (x) => (x.removed ? (x.added ? "both" : "del") : "ins");
      if (net.length === 1 && kind(net[0]) !== "both" && kind(net[0]) === kind(p)) {
        changes[changes.length - 1] = { ...next, before: last.before, hunks: net };
        continue;
      }
    }
    changes.push(next);
  }
  return changes;
}
