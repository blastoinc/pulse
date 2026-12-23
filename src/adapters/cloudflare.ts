import type { Storage } from "./storage.ts";
import type { Objects } from "./object-storage.ts";
export function cloudflare(storage: DurableObjectStorage): Storage {
  return {
    db: storage.kv,
    transaction: work => storage.transactionSync(work),
    close() {}, flush() {},
  };
}

export function r2(bucket: R2Bucket): Objects {
  return {
    async get(key) {
      const item = await bucket.get(key);
      if (item) return new Uint8Array(await item.arrayBuffer());
    },
    async put(key, body) { await bucket.put(key, body.slice()); },
    delete: key => bucket.delete(key),
  };
}

