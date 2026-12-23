import { chunks, StorageConflict, type Database, type Row } from "./database.ts";

const page = 500;
const marks = (count: number, mark: string) => Array(count).fill(mark).join(",");

export function d1(db: D1Database): Database {
  const current = db.prepare("SELECT revision FROM pulse_meta WHERE id=1");
  return {
    async load() {
      const results = await db.batch<{ revision: number }>([
        db.prepare("CREATE TABLE IF NOT EXISTS pulse_meta(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL)"),
        db.prepare("CREATE TABLE IF NOT EXISTS pulse_kv(k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
        db.prepare("INSERT OR IGNORE INTO pulse_meta(id,revision) VALUES(1,0)"),
        current,
      ]);
      const { revision } = results[3].results[0];
      const rows: Row[] = [];
      for (let after = "", more = true; more;) {
        const { results } = await db.prepare("SELECT k,v FROM pulse_kv WHERE k>? ORDER BY k LIMIT ?")
          .bind(after, page).all<{ k: string; v: string }>();
        for (const { k, v } of results) rows.push([k, v]);
        more = results.length === page;
        if (more) after = results[page - 1].k;
      }
      // Pages are separate queries, so reject a copy that spans another writer's commit.
      if ((await current.first<{ revision: number }>())?.revision !== revision)
        throw new StorageConflict("D1 changed while loading");
      return { revision, rows };
    },
    async save(revision, puts, deletes) {
      // A stale revision produces NULL, which violates NOT NULL and rolls back the whole batch.
      const statements = [db.prepare(
        "UPDATE pulse_meta SET revision=CASE WHEN revision=? THEN revision+1 END WHERE id=1",
      ).bind(revision)];
      // D1 accepts at most 100 bound parameters per statement.
      for (const rows of chunks(puts, 50))
        statements.push(db.prepare("INSERT OR REPLACE INTO pulse_kv(k,v) VALUES " + marks(rows.length, "(?,?)"))
          .bind(...rows.flat()));
      for (const keys of chunks(deletes, 100))
        statements.push(db.prepare("DELETE FROM pulse_kv WHERE k IN (" + marks(keys.length, "?") + ")")
          .bind(...keys));
      try { await db.batch(statements); }
      catch (error) {
        if (String(error).includes("pulse_meta.revision"))
          throw new StorageConflict("D1 write conflict", { cause: error });
        throw error;
      }
    },
  };
}
