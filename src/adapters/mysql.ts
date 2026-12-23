import { chunks, StorageConflict, StorageFailure, type Database } from "./database.ts";
import { createConnection, type Options } from "./mysql2.js";

type Query = (sql: string, values?: unknown[]) => Promise<unknown>;

/** Options for a direct connection. TLS with full verification is the default. */
export function mysqlUrl(input: string): Options {
  if (!/^mysql:\/\//.test(input)) throw new StorageFailure("DATABASE_URL must start with mysql://");
  const url = new URL(input);
  const database = decodeURIComponent(url.pathname.slice(1));
  const mode = url.searchParams.get("sslmode") || "verify-full";
  if (!url.hostname || !database || !["disable", "require", "verify-full"].includes(mode))
    throw new StorageFailure("DATABASE_URL needs a host, a database and a supported sslmode");
  const verify = mode === "verify-full";
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 3306),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database,
    ...(mode === "disable"
      ? { allowPublicKeyRetrieval: true }
      : { ssl: { rejectUnauthorized: verify, verifyIdentity: verify } }),
  };
}

/** Hyperdrive terminates TLS to the origin. The Worker reaches it over an internal socket. */
export function hyperdriveOptions(binding: Hyperdrive): Options {
  if (/^postgres/.test(binding.connectionString))
    throw new StorageFailure("The HYPERDRIVE binding must point to a MySQL database");
  const { host, port, user, password, database } = binding;
  return { host, port, user, password, database, allowPublicKeyRetrieval: true };
}

export function mysql(options: Options): Database {
  async function connected<T>(work: (query: Query) => Promise<T>) {
    // Workers forbid eval, which the driver otherwise uses to build row parsers.
    const connection = await createConnection({ ...options, connectTimeout: 10000, disableEval: true });
    connection.on("error", () => {});
    try {
      // Hyperdrive has no protocol-level prepared statements, so use the text protocol.
      const result = await work(async (sql, values) =>
        (await connection.query({ sql, timeout: 30000 }, values))[0]);
      await connection.end().catch(() => {});
      return result;
    } catch (error) {
      // Dropping the connection rolls back an open transaction.
      connection.destroy();
      throw error;
    }
  }
  return {
    load: () => connected(async query => {
      await query("CREATE TABLE IF NOT EXISTS pulse_meta(id INT PRIMARY KEY, revision BIGINT NOT NULL) ENGINE=InnoDB");
      await query("CREATE TABLE IF NOT EXISTS pulse_kv(k VARCHAR(512) PRIMARY KEY, v LONGTEXT NOT NULL) " +
        "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin");
      await query("INSERT IGNORE INTO pulse_meta(id,revision) VALUES(1,0)");
      await query("START TRANSACTION");
      // The lock keeps revision and rows consistent. NOW() keeps Hyperdrive from serving a cached copy.
      const [meta] = await query(
        "SELECT revision, NOW() AS fresh FROM pulse_meta WHERE id=1 FOR UPDATE") as { revision: number }[];
      const rows = await query("SELECT k, v, NOW() AS fresh FROM pulse_kv") as { k: string; v: string }[];
      await query("COMMIT");
      return { revision: Number(meta.revision), rows: rows.map(({ k, v }) => [k, v]) };
    }),
    save: (revision, puts, deletes) => connected(async query => {
      await query("START TRANSACTION");
      const { affectedRows } = await query(
        "UPDATE pulse_meta SET revision=revision+1 WHERE id=1 AND revision=?", [revision]) as { affectedRows: number };
      if (affectedRows !== 1) {
        await query("ROLLBACK");
        throw new StorageConflict("MySQL write conflict");
      }
      // Small groups keep snapshot chunks well below max_allowed_packet.
      for (const rows of chunks(puts, 20)) await query("REPLACE INTO pulse_kv(k,v) VALUES ?", [rows]);
      for (const keys of chunks(deletes, 100)) await query("DELETE FROM pulse_kv WHERE k IN (?)", [keys]);
      await query("COMMIT");
    }),
  };
}
