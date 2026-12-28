import assert from "node:assert/strict";
import { StorageConflict } from "../src/adapters/database.ts";

// Shared by the Node tests and test/worker.js, which runs it in the Workers runtime.
export async function contract(open) {
  const prefix = "test:" + crypto.randomUUID() + ":";
  const keys = store => [...store.db.list({ prefix })].map(([key]) => key).sort();
  const first = await open(), stale = await open();
  const record = { text: "Plan de revisión 'A' \\ \"b\" ? % 😀\n" };
  first.db.put(prefix + "a", record);
  first.db.put(prefix + "A", { upper: true });
  // More rows than one page, one insert group or one delete group.
  for (let i = 0; i < 520; i++) first.db.put(prefix + "n" + i, { i });
  await first.flush();

  stale.db.put(prefix + "a", {});
  await assert.rejects(stale.flush(), StorageConflict);
  await assert.rejects(stale.flush(), StorageConflict);

  const next = await open();
  assert.deepEqual(next.db.get(prefix + "a"), record);
  assert.equal(keys(next).length, 522);
  assert.throws(() => next.transaction(() => {
    next.db.delete(prefix + "a");
    throw Error("rollback");
  }), /rollback/);
  for (let i = 0; i < 520; i++) next.db.delete(prefix + "n" + i);
  await Promise.all([next.flush(), next.flush()]);

  const last = await open();
  assert.deepEqual(keys(last), [prefix + "A", prefix + "a"].sort());
  assert.deepEqual(last.db.get(prefix + "a"), record);
  for (const key of keys(last)) last.db.delete(key);
  await last.flush();
}

/** Save and load a copy that is larger than one call. */
export async function large(database, times) {
  const prefix = "large:" + crypto.randomUUID() + ":";
  const text = "\\\"'😀\t".repeat(times);
  const rows = [...Array(700)].map((_, i) => [prefix + "n" + i, JSON.stringify({ i })]);
  const gone = [prefix + "gone", "1"];
  const before = await database.load();
  await database.save(before.revision, [gone], []);
  await database.save(before.revision + 1, [[prefix + "text", text], ...rows], [gone[0]]);
  // A writer with an old copy must not change anything, however much it saves.
  await assert.rejects(database.save(before.revision + 1, [[prefix + "text", text + "!"]], []), StorageConflict);
  const after = await database.load();
  assert.equal(after.revision, before.revision + 2);
  const mine = new Map(after.rows.filter(([key]) => key.startsWith(prefix)));
  assert.equal(mine.size, 701);
  assert.ok(mine.get(prefix + "text") === text);
  await database.save(after.revision, [], [...mine.keys()]);
  assert.ok((await database.load()).rows.every(([key]) => !key.startsWith(prefix)));
}
