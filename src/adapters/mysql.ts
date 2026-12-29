import { StorageFailure, type Database } from "./database.ts";
import { tables } from "./tables.ts";

/** What blasto:mysql needs to reach the database: one of the two. */
export interface Access { MYSQL_URL?: string; HYPERDRIVE?: Hyperdrive }

/** A direct connection. TLS with full verification is the default. */
export function mysqlUrl(input: string): Access {
  if (!/^mysql:\/\//.test(input)) throw new StorageFailure("DATABASE_URL must start with mysql://");
  const url = new URL(input);
  const modes: Record<string, string> = { disable: "DISABLED", require: "REQUIRED", "verify-full": "VERIFY_IDENTITY" };
  const mode = url.searchParams.get("sslmode") || "verify-full";
  if (!url.hostname || !decodeURIComponent(url.pathname.slice(1)) || !Object.hasOwn(modes, mode))
    throw new StorageFailure("DATABASE_URL needs a host, a database and a supported sslmode");
  url.search = "?ssl-mode=" + modes[mode];
  return { MYSQL_URL: url.href };
}

/** Hyperdrive terminates TLS to the origin. The Worker reaches it over an internal socket. */
export function hyperdrive(binding: Hyperdrive): Access {
  if (/^postgres/.test(binding.connectionString))
    throw new StorageFailure("The HYPERDRIVE binding must point to a MySQL database");
  return { HYPERDRIVE: binding };
}

/** The SQL and the calls are in blasto/mysql.blasto. */
export const mysql = (access: Access): Database => tables("mysql", "MySQL", access);
