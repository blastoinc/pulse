import type { Database } from "./database.ts";
import { tables } from "./tables.ts";

/** The SQL and the calls are in blasto/d1.blasto. */
export const d1 = (db: D1Database): Database => tables("d1", "D1", { DB: db });
