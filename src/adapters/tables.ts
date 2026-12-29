import { call, either, list, num, object, oneOf, recordOf, str, type Shape } from "../blasto-runtime.ts";
import { StorageConflict, StorageFailure, type Database, type Row } from "./database.ts";

// One Blasto call holds at most 1 MiB, so this module splits a large copy into pages and pieces.

const problem = object({ error: str });
const pageRows = list(recordOf({ k: str, v: str, size: num }));
/** Characters of a value in one reply. The queries in the rules use the same number. */
const replySize = 150000;
/** UTF-16 units of a value in one call. */
const pieceSize = 75000;
/** Bytes of facts in one call. Quoting them again for the database must stay below 1 MiB. */
const callSize = 400000;
/** Rows in one call. A Blasto list holds 1,024 items and a staged row uses four. */
const callRows = 250;
/** Rows in one page. The rule passes the reply on without reading it. */
const pageLimit = 500;

const encoder = new TextEncoder();
// Facts are JSON inside JSON.
const weigh = (value: unknown) => encoder.encode(JSON.stringify(JSON.stringify(value))).length;

/** Cut a value without splitting a character in two. */
function pieces(value: string) {
  const all: string[] = [];
  for (let at = 0; at < value.length;) {
    let end = Math.min(at + pieceSize, value.length);
    if (end < value.length && /[\ud800-\udbff]/.test(value[end - 1])) end--;
    all.push(value.slice(at, end));
    at = end;
  }
  return all;
}

/** Groups of items that each fit one call. */
function batches<T>(items: T[]) {
  const all: T[][] = [];
  let size = Infinity;
  for (const item of items) {
    const weight = weigh(item);
    if (size + weight > callSize || all.at(-1)!.length === callRows) {
      all.push([]);
      size = 0;
    }
    all.at(-1)!.push(item);
    size += weight;
  }
  return all;
}

/** Records in a SQL database. The rules named here hold the SQL and make the calls. */
export function tables(rules: "mysql" | "d1", name: string, access: object): Database {
  async function ask<T>(op: string, facts: object, shape: Shape<T>): Promise<T> {
    const answer = await call(rules + "." + op, facts, either(problem, shape), access);
    if (answer && typeof answer === "object" && "error" in answer)
      throw new StorageFailure(name + ": " + (answer as { error: string }).error);
    return answer as T;
  }
  const revisionNow = async () => (await ask("open", {}, object({ revision: num }))).revision;

  async function read() {
    const revision = await revisionNow();
    const rows: Row[] = [];
    for (let after = "", limit = pageLimit; ;) {
      const found = await ask("page", { after, limit }, pageRows);
      if (!found.length) break;
      for (const { k, v, size } of found) {
        let value = v;
        for (let start = replySize + 1; start <= size; start += replySize)
          value += (await ask("piece", { key: k, start }, object({ v: str }))).v;
        rows.push([k, value]);
      }
      after = found.at(-1)!.k;
      // Long records come in smaller pages. Do not start from a full page each time.
      limit = Math.min(pageLimit, Math.max(20, found.length * 2));
    }
    // Pages are separate queries, so reject a copy that spans another writer's commit.
    return await revisionNow() === revision ? { revision, rows } : undefined;
  }
  return {
    async load() {
      for (let attempt = 0; attempt < 3; attempt++) {
        const found = await read();
        if (found) return found;
      }
      throw new StorageConflict(name + " changed while loading");
    },
    async save(revision, puts, deletes) {
      let batch: string | undefined, parts = 0;
      if (puts.length + deletes.length > callRows || weigh([puts, deletes]) > callSize) {
        // Too much for one call. Put it aside first, then apply all of it in one transaction.
        batch = crypto.randomUUID();
        const staged = [
          ...puts.flatMap(([key, value]) => pieces(value).map((piece, part) => {
            parts = Math.max(parts, part + 1);
            return [batch, key, part, piece];
          })),
          // Part -1 marks a record to delete.
          ...deletes.map(key => [batch, key, -1, ""]),
        ];
        for (const [i, group] of batches(staged).entries())
          await ask("stage", { first: i === 0, pieces: group.flat() }, oneOf("staged"));
        puts = [], deletes = [];
      }
      const answer = await ask("save", {
        revision, batch, parts, puts: puts.flat(), deletes,
      }, oneOf("saved", "conflict"));
      if (answer === "conflict") throw new StorageConflict(name + " write conflict");
    },
  };
}
