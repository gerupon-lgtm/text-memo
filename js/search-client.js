// 検索を画面とは別の処理で動かし、終わらない正規表現は時間で打ち切る

export class SearchClient {
  #worker = null;
  #ready = null;
  #pending = null;
  #id = 0;

  constructor(timeout = 2000) {
    this.timeout = timeout;
  }

  #start() {
    if (this.#worker) return this.#ready;
    const worker = new Worker(new URL("./search-worker.js", import.meta.url), { type: "module" });
    this.#worker = worker;
    this.#ready = new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.ready) return resolve();
        if (this.#pending?.id !== data.id) return;
        const { settle } = this.#pending;
        settle(data.error ? new Error(data.error) : null, data.result);
      };
      worker.onerror = () => {
        reject(new Error("failed"));
        this.#stop("failed");
      };
    });
    return this.#ready;
  }

  #stop(reason) {
    this.#worker?.terminate();
    this.#worker = null;
    this.#pending?.settle(new Error(reason));
  }

  /** 前の計算が残っていれば取り消してから始める。失敗理由は syntax / timeout / cancelled / failed */
  async run(request) {
    if (this.#pending) this.#stop("cancelled");
    const id = ++this.#id;
    await this.#start();
    if (id !== this.#id) throw new Error("cancelled");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#stop("timeout"), this.timeout);
      this.#pending = {
        id,
        settle: (error, result) => {
          clearTimeout(timer);
          this.#pending = null;
          error ? reject(error) : resolve(result);
        },
      };
      this.#worker.postMessage({ ...request, id });
    });
  }
}
