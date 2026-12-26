import { ask, discovery, oneOf } from "./blasto-runtime.ts";
import { Failure, id } from "./types.ts";

export const version = "2026-12-22";
export const capabilities = discovery.capabilities;
const lockKey = "migration_locks:system",
  history = "schema_migrations:",
  snapshots = "system_snapshots:";
const threshold = 3,
  window_ms = 300_000;
const busy = () => new Failure(409, "Recovery operation in progress");
class SnapshotFailure extends Failure {}
const corrupt = () => new Failure(409, "Snapshot integrity check failed");
async function sha256(text: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}

// Immutable, declarative steps. Hash the actual operations, independent of bundler output.
type Step = {
  version: number;
  name: string;
  prefix: string;
  defaults: Record<string, unknown>;
  drop?: string[];
  erase?: string[];
};
export const migrations: Step[] = [
  {
    version: 1,
    name: "Default workspace email preferences",
    prefix: "settings:",
    defaults: { email_notifications: false },
  },
  {
    version: 2,
    name: "Default project share access",
    prefix: "share:",
    defaults: { role: "viewer" },
  },
  {
    version: 3,
    name: "Default public feed research opt-in",
    prefix: "settings:",
    defaults: {
      external_sources_enabled: false,
      external_sources: { hacker_news: false, reddit: false, github: false, app_store: false },
    },
  },
  {
    version: 4,
    name: "Remove leftover connection and source settings",
    prefix: "settings:",
    defaults: {},
    drop: ["external_sources_enabled", "external_sources", "core_url", "vibe_url"],
    erase: ["help-core:"],
  },
];
type Row = {
  version: number;
  name: string;
  checksum: string;
  applied_at: number;
  status: string;
};
type Snapshot = {
  id: string;
  label: string;
  schema_version: number;
  checksum: string;
  created_at: number;
  is_last_known_good: boolean;
  state_json: string;
  chunks: number;
  schema_only: boolean;
};
type Lease = { owner: string; expires_at: number };
export type Transaction = (work: () => void) => void;
type Changes = Map<string, unknown>;
const prefixes = ["run:", "opp:", "sheet:", "settings:", "share:", history];
const managed = (key: string) =>
  prefixes.some((prefix) => key.startsWith(prefix));
const metadata = ({
  id,
  label,
  schema_version,
  checksum,
  created_at,
  is_last_known_good,
  schema_only,
}: Snapshot) => ({
  id,
  label,
  schema_version,
  checksum,
  created_at,
  is_last_known_good,
  schema_only,
});

export class MigrationEngine {
  db: SyncKvStorage;
  transaction?: Transaction;
  constructor(db: SyncKvStorage, transaction?: Transaction) {
    this.db = db;
    this.transaction = transaction;
  }
  private rows<T>(prefix: string) {
    return Array.from(this.db.list<T>({ prefix }), ([, v]) => v);
  }
  private applied() {
    return this.rows<Row>(history).sort((a, b) => a.version - b.version);
  }
  private state() {
    return prefixes.flatMap((prefix) => Array.from(this.db.list({ prefix })));
  }
  private crashes() {
    return (this.db.get<number[]>("watchdog") ?? []).filter(
      (t) => t > Date.now() - window_ms,
    );
  }
  get safe() {
    return !!this.db.get("safe_mode");
  }
  get locked() {
    return (this.db.get<Lease>(lockKey)?.expires_at ?? 0) > Date.now();
  }
  list() {
    return this.rows<Snapshot>(snapshots)
      .map(metadata)
      .sort((a, b) => b.created_at - a.created_at);
  }
  health() {
    const safe_mode = this.safe;
    return {
      schema_version: this.applied().at(-1)?.version ?? 0,
      safe_mode,
      last_known_good_snapshot: this.db.get<string>("last_good") ?? null,
      recovery_status: ask("route.recovery_status", { safe: safe_mode, locked: this.locked },
        oneOf("healthy", "running", "safe_mode")),
      watchdog: { crashes: this.crashes().length, threshold, window_ms },
    };
  }
  async status() {
    const expected = await this.expected(),
      applied = this.applied();
    const valid = this.valid(applied, expected);
    return {
      ...this.health(),
      applied,
      pending: migrations
        .slice(applied.length)
        .map(({ version, name }) => ({ version, name })),
      migration_status: ask("route.migration_status", { valid, pending: applied.length < migrations.length },
        oneOf("checksum_mismatch", "pending", "current")),
    };
  }
  private expected() {
    return Promise.all(migrations.map((step) => sha256(JSON.stringify(step))));
  }
  private valid(rows: Row[], hashes: string[]) {
    return rows.every(
      (r, i) =>
        r.version === i + 1 &&
        r.status === "applied" &&
        r.name === migrations[i]?.name &&
        r.checksum === hashes[i],
    );
  }
  // Durable Objects use SQLite transactionSync. Synchronous test adapters undo a failed batch.
  private commit(changes: Changes) {
    const apply = () => {
      for (const [k, v] of changes)
        v === undefined ? this.db.delete(k) : this.db.put(k, v);
    };
    if (this.transaction) return this.transaction(apply);
    const before = new Map(
      Array.from(changes.keys(), (k) => [k, this.db.get(k)]),
    );
    try {
      apply();
    } catch (e) {
      for (const [k, v] of before)
        v === undefined ? this.db.delete(k) : this.db.put(k, v);
      throw e;
    }
  }
  private async lease<T>(work: (check: () => void) => Promise<T>) {
    if (this.locked) throw busy();
    const owner = id(),
      acquired_at = Date.now(),
      expires_at = acquired_at + 60_000;
    this.db.put(lockKey, {
      lock_key: "system",
      owner,
      acquired_at,
      expires_at,
    });
    const mine = () => this.db.get<Lease>(lockKey)?.owner === owner;
    const check = () => {
      if (!mine() || Date.now() >= expires_at) throw busy();
    };
    try {
      return await work(check);
    } finally {
      if (mine()) this.db.delete(lockKey);
    }
  }
  private event(
    batch: Changes,
    kind: string,
    snapshot_id: string | null = null,
  ) {
    const key = id();
    batch.set("recovery_events:" + key, {
      id: key,
      kind,
      component: "blasto-pulse",
      message: kind.replaceAll("_", " "),
      snapshot_id,
      details_json: JSON.stringify({
        crashes: (
          (batch.get("watchdog") as number[] | undefined) ?? this.crashes()
        ).length,
      }),
      created_at: Date.now(),
    });
  }
  private markGood(batch: Changes, row: Snapshot) {
    const previous = this.db.get<string>("last_good");
    if (previous && previous !== row.id) {
      const old = this.db.get<Snapshot>(snapshots + previous);
      if (old)
        batch.set(snapshots + previous, { ...old, is_last_known_good: false });
    }
    row.is_last_known_good = true;
    batch.set(snapshots + row.id, row);
    batch.set("last_good", row.id);
  }
  private async capture(label: string, check: () => void, automatic = false) {
    const entries = this.state(),
      schema_only = automatic && !entries.some(([k]) => !k.startsWith(history));
    const json = JSON.stringify({ schema_only, entries }),
      checksum = await sha256(json);
    check();
    const batch: Changes = new Map();
    const key = id();
    // Keep each KV value below SQLite's per-value limit even for multi-byte text.
    const size = 30000;
    const row: Snapshot = {
      schema_only,
      id: key,
      label,
      schema_version: this.health().schema_version,
      checksum,
      created_at: Date.now(),
      is_last_known_good: true,
      state_json: json.slice(0, size),
      chunks: Math.ceil(json.length / size),
    };
    for (let i = 1; i < row.chunks; i++)
      batch.set(
        "snapshot_parts:" + key + ":" + i,
        json.slice(i * size, (i + 1) * size),
      );
    this.markGood(batch, row);
    this.event(batch, "snapshot_created", key);
    this.commit(batch);
    return metadata(row);
  }
  snapshot(label: string) {
    return this.lease(async (check) => {
      if (
        this.safe ||
        (await this.status()).migration_status === "checksum_mismatch"
      )
        throw new Failure(409, "Resolve recovery before creating a snapshot");
      return this.capture(label, check);
    });
  }
  private async restore(
    key: string | undefined,
    check: () => void,
    safe: boolean,
  ) {
    const row = key && this.db.get<Snapshot>(snapshots + key);
    if (!row) throw new Failure(404, "Snapshot not found");
    if (!Number.isSafeInteger(row.chunks) || row.chunks < 1) throw corrupt();
    let json = row.state_json;
    for (let i = 1; i < row.chunks; i++) {
      const part = this.db.get<string>("snapshot_parts:" + key + ":" + i);
      if (!part) throw corrupt();
      json += part;
    }
    if (row.id !== key || (await sha256(json)) !== row.checksum)
      throw corrupt();
    const {
      entries,
      schema_only,
    }: { entries: [string, unknown][]; schema_only: boolean } =
      JSON.parse(json);
    if (schema_only !== row.schema_only) throw corrupt();
    if (!Array.isArray(entries) || entries.some(([k]) => !managed(k)))
      throw corrupt();
    const rows = entries
      .filter(([k]) => k.startsWith(history))
      .map(([, r]) => r as Row)
      .sort((a, b) => a.version - b.version);
    if (
      rows.length !== row.schema_version ||
      !this.valid(rows, await this.expected())
    )
      throw corrupt();
    check();
    const batch: Changes = new Map(
      this.state()
        .filter(([k]) => !row.schema_only || k.startsWith(history))
        .map(([k]) => [k, undefined]),
    );
    for (const [k, v] of entries) {
      // A rollback must not resurrect revoked grants or upgrade a current viewer.
      if (k.startsWith("share:")) {
        const current = this.db.get<{ role: string }>(k);
        if (!current) continue;
        if (
          current.role !== "editor" &&
          (v as { role: string })?.role === "editor"
        ) {
          batch.set(k, { ...(v as object), role: "viewer" });
          continue;
        }
      }
      batch.set(k, v);
    }
    batch.set("safe_mode", safe);
    if (!safe) {
      batch.set("watchdog", []);
      this.markGood(batch, row);
    }
    this.event(batch, safe ? "automatic_rollback" : "rollback", row.id);
    this.commit(batch);
    return metadata(row);
  }
  rollback(key?: string) {
    return this.lease((check) =>
      this.restore(key ?? this.db.get<string>("last_good"), check, false),
    );
  }
  private async recover(check: () => void) {
    check();
    try {
      await this.restore(this.db.get<string>("last_good"), check, true);
    } catch {
      check();
      const batch: Changes = new Map();
      this.event(batch, "restore_failed");
      this.commit(batch);
    }
  }
  private async migrate(dry_run: boolean, check: () => void) {
    const rows = this.applied(),
      hashes = await this.expected();
    if (!this.valid(rows, hashes))
      throw new Failure(409, "Migration checksum mismatch");
    const pending = migrations.slice(rows.length);
    if (pending.length && !dry_run) {
      try {
        await this.capture("Before schema " + pending[0].version, check, true);
      } catch {
        // No step has run. Replaying an older backup here could destroy newer work.
        check();
        this.db.put("safe_mode", true);
        throw new SnapshotFailure(503, "Unable to save pre-migration snapshot");
      }
    }
    const batch: Changes = new Map();
    for (const step of pending) {
      for (const [key, value] of this.db.list({ prefix: step.prefix })) {
        const current = batch.get(key) ?? value;
        if (!current || typeof current !== "object" || Array.isArray(current))
          throw new Failure(409, "Invalid migration input");
        const next = { ...step.defaults, ...current } as Record<string, unknown>;
        for (const field of step.drop ?? []) delete next[field];
        batch.set(key, next);
      }
      for (const prefix of step.erase ?? []) {
        for (const [key] of this.db.list({ prefix })) batch.set(key, undefined);
      }
      const { version, name } = step;
      batch.set(history + version, {
        version,
        name,
        checksum: hashes[version - 1],
        applied_at: Date.now(),
        status: "applied",
      });
    }
    check();
    if (!dry_run && (pending.length || this.safe)) {
      batch.set("safe_mode", false);
      if (this.safe) batch.set("watchdog", []);
      this.event(batch, "migrations_completed");
      this.commit(batch);
    }
    return { dry_run, versions: pending.map((s) => s.version) };
  }
  run(dry = false) {
    return this.lease(async (check) => {
      try {
        return await this.migrate(dry, check);
      } catch (e) {
        if (!dry) await this.failed(check, "migration_failed", e);
        throw e;
      }
    });
  }
  private async failed(check: () => void, kind: string, cause?: unknown) {
    check();
    const batch: Changes = new Map();
    const crashes = [...this.crashes(), Date.now()].slice(-threshold);
    if (kind !== "migration_failed") batch.set("watchdog", crashes);
    const rollback = kind !== "boot_crash" || crashes.length >= threshold;
    if (rollback) batch.set("safe_mode", true);
    this.event(batch, kind);
    this.commit(batch);
    if (rollback && !(cause instanceof SnapshotFailure))
      await this.recover(check);
    return rollback;
  }
  report() {
    return this.lease(async (check) => ({
      rollback_triggered: await this.failed(check, "boot_crash"),
    }));
  }
  async boot(exclusive = false) {
    let incidents = 0;
    // A newly constructed singleton Durable Object has no surviving request handlers.
    if (exclusive) this.db.delete(lockKey);
    try {
      await this.lease(async (check) => {
        if (this.db.get("boot_pending")) {
          incidents++;
          await this.failed(check, "boot_crash");
        }
        this.db.put("boot_pending", true);
        try {
          if (!this.safe) await this.migrate(false, check);
        } catch (e) {
          incidents++;
          await this.failed(check, "boot_failed", e);
        }
        check();
        this.db.delete("boot_pending");
      });
    } catch (e) {
      if (!(e instanceof Failure && e.status === 409 && this.locked))
        this.db.put("safe_mode", true);
    }
    return incidents;
  }
}
