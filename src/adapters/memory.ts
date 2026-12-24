import type { Transaction } from "../migrations.ts";

// Pulse uses only these four synchronous KV operations.
export function memory(entries: [string, unknown][] = []) {
  const data = new Map(entries);
  const db = {
    get(key: string) { return structuredClone(data.get(key)); },
    put(key: string, value: unknown) { data.set(key, structuredClone(value)); },
    delete(key: string) { return data.delete(key); },
    list({ prefix = "" } = {}) {
      return new Map([...data].filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a < b ? -1 : 1)
        .map(([k, v]) => [k, structuredClone(v)] as const));
    },
  } as unknown as SyncKvStorage;
  const transaction: Transaction = work => {
    const before = new Map(data);
    try { work(); }
    catch (error) {
      data.clear();
      for (const [k, v] of before) data.set(k, v);
      throw error;
    }
  };
  return { data, db, transaction };
}
