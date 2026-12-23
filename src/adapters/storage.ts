import type { Transaction } from "../migrations.ts";

export interface Storage {
  db: SyncKvStorage;
  transaction: Transaction;
  close(): void;
  flush(): void;
}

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

export async function sqlite(path: string): Promise<Storage> {
  const { DatabaseSync } = await import("node:sqlite");
  const sql = new DatabaseSync(path);
  sql.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS pulse(k TEXT PRIMARY KEY,v TEXT NOT NULL)");
  const read = sql.prepare("SELECT v FROM pulse WHERE k=?");
  const write = sql.prepare("INSERT OR REPLACE INTO pulse VALUES(?,?)");
  const remove = sql.prepare("DELETE FROM pulse WHERE k=?");
  const scan = sql.prepare("SELECT k,v FROM pulse WHERE instr(k,?)=1 ORDER BY k");
  const db = {
    get(k: string) {
      const row = read.get(k);
      return row && JSON.parse(String(row.v));
    },
    put(k: string, v: unknown) { write.run(k, JSON.stringify(v)); },
    delete(k: string) { return !!remove.run(k).changes; },
    list({ prefix = "" } = {}) {
      return new Map(scan.all(prefix).map(r => [String(r.k), JSON.parse(String(r.v))]));
    },
  } as unknown as SyncKvStorage;
  return {
    db, close: () => sql.close(), flush() {},
    transaction(work) {
      sql.exec("BEGIN IMMEDIATE");
      try { work(); sql.exec("COMMIT"); }
      catch (e) { sql.exec("ROLLBACK"); throw e; }
    },
  };
}

export function postgresSslMode(url: URL) {
  return url.searchParams.get("sslmode") || "prefer";
}

export class PostgresConflict extends Error {}

// One writer per installation. A revision conflict stops stale writers.
export async function postgres(url: string): Promise<Storage> {
  if (!/^postgres(ql)?:\/\//.test(url)) throw Error("DATABASE_URL");
  const { execFileSync } = await import("node:child_process");
  const dbUrl = new URL(url);
  const connection = {
    PGHOST: dbUrl.hostname.replace(/^\[|\]$/g, ""), PGPORT: dbUrl.port || "5432",
    PGUSER: decodeURIComponent(dbUrl.username), PGPASSWORD: decodeURIComponent(dbUrl.password),
    PGDATABASE: decodeURIComponent(dbUrl.pathname.slice(1)),
    PGSSLMODE: postgresSslMode(dbUrl),
    PGSSLROOTCERT: dbUrl.searchParams.get("sslrootcert") || "/etc/ssl/certs/ca-certificates.crt",
  };
  const query = (input: string) => execFileSync("psql", ["-XqAt", "-v", "ON_ERROR_STOP=1"], {
    env: { ...connection, PGCONNECT_TIMEOUT: "5", PGCLIENTENCODING: "UTF8" },
    input, encoding: "utf8", timeout: 30000, maxBuffer: 67108864,
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
  const [revision, rows] = JSON.parse(query(`
    CREATE TABLE IF NOT EXISTS pulse_state(id int PRIMARY KEY, revision bigint, entries json);
    INSERT INTO pulse_state VALUES(1,0,'[]') ON CONFLICT DO NOTHING;
    SELECT json_build_array(revision,entries) FROM pulse_state WHERE id=1;`));
  let version = Number(revision);
  const { data, db, transaction } = memory(rows);
  let saved = JSON.stringify([...data]);
  return {
    db, transaction, close() {},
    flush() {
      const value = JSON.stringify([...data]);
      if (saved === value) return;
      const hex = Array.from(new TextEncoder().encode(value),
        b => b.toString(16).padStart(2, "0")).join("");
      const result = query(`UPDATE pulse_state SET revision=revision+1,
        entries=convert_from(decode('${hex}','hex'),'UTF8')::json
        WHERE id=1 AND revision=${version} RETURNING revision;`);
      if (Number(result) !== version + 1) {
        const [revision, entries] = JSON.parse(query(
          "SELECT json_build_array(revision,entries) FROM pulse_state WHERE id=1;"));
        data.clear();
        for (const [k, v] of entries) data.set(k, v);
        version = Number(revision);
        saved = JSON.stringify([...data]);
        throw new PostgresConflict("Postgres write conflict");
      }
      version++;
      saved = value;
    },
  };
}
