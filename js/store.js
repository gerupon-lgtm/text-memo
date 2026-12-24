// メモを1件ずつローカルストレージに保存する

const PREFIX = "textmemo:memo:";
const BROKEN = "textmemo:broken:";
const SETTINGS = "textmemo:settings";
export const VERSION = 1;

export class ConflictError extends Error {
  constructor(current) {
    super("conflict");
    this.current = current;
  }
}

const newId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function newMemo(fields = {}) {
  return { v: VERSION, id: newId(), rev: "", name: "", type: "txt", ext: "txt", enc: "", eol: "", body: "", createdAt: "", updatedAt: "", ...fields };
}

export const memoKey = (id) => PREFIX + id;

export class Store {
  constructor(storage, now = () => new Date().toISOString()) {
    this.storage = storage;
    this.now = now;
  }

  get(id) {
    const raw = this.storage.getItem(PREFIX + id);
    if (raw === null) return null;
    let memo;
    try {
      memo = JSON.parse(raw);
    } catch {}
    if (typeof memo?.body !== "string" || typeof memo.id !== "string") {
      try {
        // 消さずに別の場所へ退避する。退避できなければ元の場所に残す
        this.storage.setItem(BROKEN + id, raw);
        this.storage.removeItem(PREFIX + id);
      } catch {}
      return null;
    }
    return memo.v > VERSION ? null : memo; // 新しい版のデータには触らない
  }

  list() {
    const ids = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (key.startsWith(PREFIX)) ids.push(key.slice(PREFIX.length));
    }
    return ids
      .map((id) => this.get(id))
      .filter(Boolean)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  /** 別の画面で更新されていたら ConflictError。容量不足などは端末側のエラーがそのまま出る */
  save(memo, { force = false } = {}) {
    const current = this.get(memo.id);
    if (!force && current && current.rev !== memo.rev) throw new ConflictError(current);
    const at = this.now();
    const next = { ...memo, rev: newId(), createdAt: memo.createdAt || at, updatedAt: at };
    this.storage.setItem(PREFIX + memo.id, JSON.stringify(next));
    return next;
  }

  /** 削除の取り消し用。日時も元のまま戻す */
  restore(memo) {
    this.storage.setItem(PREFIX + memo.id, JSON.stringify(memo));
  }

  remove(id) {
    this.storage.removeItem(PREFIX + id);
  }

  settings() {
    try {
      return JSON.parse(this.storage.getItem(SETTINGS)) ?? {};
    } catch {
      return {};
    }
  }

  setSettings(patch) {
    try {
      this.storage.setItem(SETTINGS, JSON.stringify({ ...this.settings(), ...patch }));
    } catch {} // 設定が残らなくても、書く作業は止めない
  }
}
