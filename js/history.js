// 元に戻す・やり直し。続けて打った文字は1回分にまとめる

export class History {
  constructor(text, { gap = 700, limit = 300, chars = 2e7 } = {}) {
    this.items = [{ text, caret: 0 }];
    this.at = 0;
    this.last = -Infinity;
    Object.assign(this, { gap, limit, chars });
  }

  get text() {
    return this.items[this.at].text;
  }

  /** from は操作前のカーソル位置（戻したときに使う）。merge=true は連続入力。join=true は間があいてもまとめる（日本語の変換中）。
   *  label と cancels は変更の一覧用。false は置換など、必ず1回分として残す操作 */
  push(text, caret, { merge = false, time = Date.now(), from, join = false, label = "", cancels } = {}) {
    if (text === this.text) return;
    if (from !== undefined) this.items[this.at].caret = from;
    const redo = this.at < this.items.length - 1;
    this.items.length = this.at + 1;
    const item = { text, caret, label, time, cancels };
    if (merge && !redo && this.at > 0 && (join || time - this.last < this.gap)) this.items[this.at] = item;
    else {
      this.items.push(item);
      this.at++;
    }
    this.last = merge ? time : -Infinity;
    let total = this.items.reduce((n, i) => n + i.text.length, 0);
    while (this.items.length > 2 && (this.items.length > this.limit || total > this.chars)) {
      total -= this.items.shift().text.length;
      this.at--;
    }
  }

  undo() {
    if (!this.at) return null;
    this.last = -Infinity;
    return this.items[--this.at];
  }

  redo() {
    if (this.at >= this.items.length - 1) return null;
    this.last = -Infinity;
    return this.items[++this.at];
  }

  get canUndo() {
    return this.at > 0;
  }

  get canRedo() {
    return this.at < this.items.length - 1;
  }
}
