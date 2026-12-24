import { memory } from "./memory.ts";
import type { Storage } from "./storage.ts";

export type Row = [key: string, value: string];
export interface Database {
  load(): Promise<{ revision: number; rows: Row[] }>;
  /** Apply every change or none. Throw StorageConflict when the revision is stale. */
  save(revision: number, puts: Row[], deletes: string[]): Promise<void>;
}
export interface RemoteStorage extends Pick<Storage, "db" | "transaction"> {
  flush(): Promise<void>;
}
export class StorageFailure extends Error {}
export class StorageConflict extends StorageFailure {}

export const failure = (cause: unknown) =>
  cause instanceof StorageFailure ? cause : new StorageFailure("Database request failed", { cause });

export function chunks<T>(items: T[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) },
    (_, i) => items.slice(i * size, (i + 1) * size));
}

// Pulse needs synchronous KV. Network databases load once, then persist changed keys per request.
export async function remote(database: Database): Promise<RemoteStorage> {
  const loaded = await database.load().catch(error => { throw failure(error); });
  let revision = loaded.revision;
  const { data, db: kv, transaction } = memory(
    loaded.rows.map(([key, value]) => [key, JSON.parse(value)]));
  const changed = new Set<string>();
  const db: SyncKvStorage = {
    get<T>(key: string) { return kv.get<T>(key); },
    list<T>(options?: SyncKvListOptions) { return kv.list<T>(options); },
    put(key, value) {
      kv.put(key, value);
      changed.add(key);
    },
    delete(key) {
      const existed = kv.delete(key);
      if (existed) changed.add(key);
      return existed;
    },
  };
  let failed: StorageFailure | undefined;
  let tail = Promise.resolve();
  async function save() {
    // After a failed write this copy can differ from the database. Callers must reopen it.
    if (failed) throw failed;
    if (!changed.size) return;
    const puts: Row[] = [], deletes: string[] = [];
    for (const key of changed) {
      if (data.has(key)) puts.push([key, JSON.stringify(data.get(key))]);
      else deletes.push(key);
    }
    changed.clear();
    try {
      await database.save(revision, puts, deletes);
      revision++;
    } catch (error) { throw failed = failure(error); }
  }
  return {
    db, transaction,
    flush() {
      const run = tail.then(save);
      tail = run.catch(() => {});
      return run;
    },
  };
}
