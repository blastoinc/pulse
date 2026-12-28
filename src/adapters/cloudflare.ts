import type { Storage } from "./storage.ts";
export function cloudflare(storage: DurableObjectStorage): Storage {
  return {
    db: storage.kv,
    transaction: work => storage.transactionSync(work),
    close() {}, flush() {},
  };
}
