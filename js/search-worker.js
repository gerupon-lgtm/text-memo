import { findAll, replaceIn } from "./search.js";

self.onmessage = ({ data }) => {
  try {
    const result =
      data.op === "find"
        ? findAll(data.texts, data.query)
        : replaceIn(data.texts, data.query, data.replacement, data.only);
    self.postMessage({ id: data.id, result });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof SyntaxError ? "syntax" : "failed" });
  }
};
self.postMessage({ ready: true });
