// Binary and JSON transport for the Blasto importer. Nothing in this module
// writes to memory, sends an upload to a peer or extracts files to disk.
import {
  ask, bool, constant, flags, list, maybe, nullable, num, object, oneOf, str, type Answer,
} from "./blasto-runtime.ts";
import { Failure, RulesFailure } from "./failure.ts";
import { id, type Body } from "./types.ts";

const limits = () => constant("import.limits", object({ transport: num, json: num, files: num, expanded: num }));
function refuse(reason: "invalid" | "large" | "archiveInvalid"): never {
  return ask("import." + reason, {}, () => { throw new RulesFailure(); });
}

async function bounded(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      refuse("large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return bytes;
}

export async function readImport(req: Request): Promise<Body> {
  const type = req.headers.get("Content-Type") ?? "";
  const multipart = /^multipart\/form-data\b/i.test(type);
  const limit = multipart ? limits().transport : limits().json;
  if (Number(req.headers.get("Content-Length")) > limit) refuse("large");
  if (!req.body) refuse("invalid");
  const bytes = await bounded(req.body, limit);
  try {
    if (multipart) {
      const form = await new Response(bytes, { headers: { "Content-Type": type } }).formData();
      return Object.fromEntries(form);
    }
    const value = JSON.parse(utf8.decode(bytes));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Reject malformed input without echoing any part of it. */ }
  return refuse("invalid");
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const b of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255];
  return (crc ^ -1) >>> 0;
}

// Single-disk ZIP, stored and raw DEFLATE. Read sizes from the directory so
// streaming writers with data descriptors work. Bound output independently
// of the declared sizes, and verify the local header, length and CRC.
async function* unzip(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const name = (at: number, size: number) => utf8.decode(new Uint8Array(buffer, at, size));
  let end = buffer.byteLength - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== buffer.byteLength)) end--;
  if (end < min || u32(end + 4) !== 0) refuse("archiveInvalid");
  const count = u16(end + 10);
  if (count > limits().files) refuse("large");
  const start = u32(end + 16);
  if (count !== u16(end + 8) || start + u32(end + 12) !== end) refuse("archiveInvalid");
  let offset = start, total = 0;
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50 || u16(offset + 34)) refuse("archiveInvalid");
    const size = u32(offset + 24);
    total += size;
    if (total > limits().expanded) refuse("large");
    const filename = name(offset + 46, u16(offset + 28));
    if (filename.includes("\0")) refuse("archiveInvalid");
    entries.push({ filename, size, local: u32(offset + 42), method: u16(offset + 10),
      compressed: u32(offset + 20), checksum: u32(offset + 16) });
    offset += 46 + u16(offset + 28) + u16(offset + 30) + u16(offset + 32);
  }
  if (offset !== end) refuse("archiveInvalid");
  for (let i = 0; i < count; i += 100) {
    const batch = entries.slice(i, i + 100);
    const names = batch.map(e => e.filename);
    const read = ask("import.names", { names }, flags(batch.length));
    for (const [j, entry] of batch.entries()) {
      if (!read[j]) continue;
      const { filename, size, local, method, compressed, checksum } = entry;
      if (local + 30 > start || u32(local) !== 0x04034b50 || (u16(local + 6) & 1) || u16(local + 8) !== method ||
          name(local + 30, u16(local + 26)) !== filename || (method !== 0 && method !== 8)) refuse("archiveInvalid");
      const at = local + 30 + u16(local + 26) + u16(local + 28);
      if (at + compressed > start) refuse("archiveInvalid");
      const packed = new Uint8Array(buffer, at, compressed);
      const bytes = method === 0 ? packed :
        await bounded(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")), size);
      if (bytes.length !== size || crc32(bytes) !== checksum ||
          (bytes[0] === 80 && bytes[1] === 75 && bytes[2] === 3 && bytes[3] === 4)) refuse("archiveInvalid");
      yield { filename, text: utf8.decode(bytes) };
    }
  }
}

async function* documents(body: Body) {
  const file = body.file instanceof File ? body.file : undefined;
  const text = typeof body.text === "string" ? body.text : "";
  const filename = file?.name ?? "";
  const { format, archive } = ask("import.input", {
    format: body.format, source: body.source, file: !!file, filename,
    size: file?.size ?? encoder.encode(text).length, pasted: !!text,
  }, object({ format: str, archive: bool }));
  try {
    if (file && archive) {
      for await (const doc of unzip(await file.arrayBuffer())) yield { ...doc, format };
    } else yield { filename, text: file ? utf8.decode(await file.arrayBuffer()) : text, format };
  } catch (error) {
    if (error instanceof Failure) throw error;
    refuse(archive ? "archiveInvalid" : "invalid");
  }
}

// Send complete lines where possible. Oversize lines use the same Blasto
// framing rule to carry unfinished sentences and private key blocks.
function* textBatches(text: string) {
  const lines = text.replace(/\r\n?/g, "\n");
  const shape = object({ value: str, inside: bool, tail: str });
  let start = 0;
  let frame: Answer<typeof shape> = { value: "", inside: false, tail: "" };
  do {
    let end = start;
    for (let i = 0; i < 200 && end < lines.length; i++) {
      const next = lines.indexOf("\n", end);
      const after = next < 0 ? lines.length : next + 1;
      if (end > start && after - start > 16384) break;
      end = after;
    }
    if (!start && end === lines.length && end <= 16384) {
      yield lines;
      return;
    }
    while (start < end) {
      let stop = Math.min(start + 16384, end);
      if (stop < end && /[\ud800-\udbff]/.test(lines[stop - 1])) stop--;
      frame = ask("import.frame", {
        value: lines.slice(start, stop), more: stop < end, inside: frame.inside, tail: frame.tail,
      }, shape);
      if (frame.value) yield frame.value;
      start = stop;
    }
  } while (start < lines.length);
}

// Partition large JSON collections without interpreting their fields.
// Carry the enclosing shape through each bounded WASI invocation.
function* jsonBatches(data: unknown, depth = 0): Generator<unknown> {
  if (depth > 32) refuse("large");
  const bytes = encoder.encode(JSON.stringify(data)).length;
  if (bytes <= 38000 && (!Array.isArray(data) || data.length <= 500)) {
    yield data;
    return;
  }
  if (typeof data === "string") {
    for (const batch of textBatches(data)) yield batch;
    return;
  }
  if (!data || typeof data !== "object") refuse("large");
  if (Array.isArray(data)) {
    if (data.length === 1) {
      for (const child of jsonBatches(data[0], depth + 1)) yield [child];
    } else {
      const middle = Math.floor(data.length / 2);
      yield* jsonBatches(data.slice(0, middle), depth + 1);
      yield* jsonBatches(data.slice(middle), depth + 1);
    }
    return;
  }
  const fields = Object.entries(data);
  if (fields.length === 1 && encoder.encode(fields[0][0]).length > 38000) refuse("large");
  const sizes = fields.map(([, value]) => encoder.encode(JSON.stringify(value)).length);
  const largest = sizes.reduce((a, b, i) => sizes[a] > b ? a : i, 0);
  const [key, value] = fields[largest];
  if (fields.length > 500 || sizes[largest] * 2 < bytes) {
    const middle = Math.floor(fields.length / 2);
    yield* jsonBatches(Object.fromEntries(fields.slice(0, middle)), depth + 1);
    yield* jsonBatches(Object.fromEntries(fields.slice(middle)), depth + 1);
  } else {
    for (const child of jsonBatches(value, depth + 1)) yield { ...data, [key]: child };
  }
}

const category = oneOf("background", "interest", "preference", "convention", "project_learning", "goal");
const formatName = oneOf("chatgpt_export", "chatgpt_memory", "claude", "cursor", "blasto", "text", "markdown", "json");
const part = object({ content: str, category: str, conversation: bool, pinned: bool, company: bool });
const parsed = object({ format_detected: formatName, skipped: num, parts: list(part) });
const prepared = object({
  content: str, category, confidence: num, pinned: bool, company: bool, redacted: bool, dropped: bool, contact: bool,
});
const candidateFields = {
  index: num, candidate_id: str, category, content: str, pinned: bool, confidence: num, duplicate_of: nullable(str),
  selected: bool, status: oneOf("new", "duplicate", "forgotten_before", "secret_removed", "dropped_secret"),
  redactions: list(oneOf("contact", "secret")), note: maybe(oneOf("personal_only")),
};
export const candidate = object(candidateFields);
export const legacyCandidate = object({ ...candidateFields,
  status: oneOf("new", "duplicate", "previously_forgotten", "secret_removed", "dropped_secret"),
});
const counts = object({
  new: num, duplicate: num, forgotten_before: num, previously_forgotten: num, secret_removed: num, redacted: num,
  dropped_secret: num, skipped: num,
});
export const summary = {
  source: oneOf("chatgpt", "claude", "cursor", "blasto", "generic"), format_detected: formatName, counts, preview_id: str,
};
type Item = Answer<typeof candidate>;
type Match = { id: string; active: boolean };
type Preview = { user: string; scope: string; expires: number; source: string; preview_id: string; items: Item[] };
const prefix = "memory_import_preview:";
const expiry = "memory_import_expiry:";
const previewKey = (user: string, scope: string, preview: string) => prefix + user + ":" + scope + ":" + preview;

// These synchronous adapters have no native TTL. Sweep a metadata-only
// index on access without reading other accounts' review data. Authorization
// also checks the deadline independently, including after a restart.
export function expireImports(db: SyncKvStorage) {
  const now = Date.now();
  for (const [index, { key, expires }] of db.list<{ key: string; expires: number }>({ prefix: expiry })) {
    if (ask("import.expired", { now, expires }, bool)) {
      db.delete(key);
      db.delete(index);
    }
  }
}

export function storePreview(db: SyncKvStorage, key: string, record?: Preview) {
  if (record) {
    db.put(expiry + key, { key, expires: record.expires });
    db.put(key, record);
  } else {
    db.delete(key);
    db.delete(expiry + key);
  }
}

export async function makePreview(body: Body, user: string, scope: string, admin: boolean,
  match: (row: { category: string; content: string }) => Match | undefined) {
  const items: Item[] = [];
  let format: string | undefined, skipped = 0, bytes = 0;
  for await (const doc of documents(body)) {
    let data: unknown = doc.text;
    if (/^\s*[\[{]/.test(doc.text)) {
      try { data = JSON.parse(doc.text); } catch { /* Let the format rule validate prose. */ }
    }
    const batches = typeof data === "string" ? textBatches(data) : jsonBatches(data);
    let hint = doc.format;
    for (const data of batches) {
      const result = ask("import.parse", { format: hint, filename: doc.filename, data }, parsed);
      hint = result.format_detected;
      format ??= result.format_detected;
      skipped += result.skipped;
      for (let i = 0; i < result.parts.length; i += 100) {
        const parts = result.parts.slice(i, i + 100);
        const batch = ask("import.prepare", { scope, parts }, object({ rows: list(prepared), skipped: num }));
        skipped += batch.skipped;
        for (let j = 0; j < batch.rows.length; j += 100) {
          const rows = batch.rows.slice(j, j + 100);
          const matches = rows.map(row => {
            const old = match(row);
            return old && { id: old.id, active: old.active };
          });
          const reviewed = ask("import.review", { rows, matches, admin, start: items.length }, list(candidate));
          // Stop accumulating as soon as the review would exceed the
          // compiler's 1 MiB packed JSON input for memory.response.
          bytes += encoder.encode(JSON.stringify(reviewed)).length;
          if (bytes > 1048576) refuse("large");
          items.push(...reviewed);
        }
      }
    }
  }
  if (!format) refuse("invalid");
  const statuses = [];
  for (let i = 0; i < items.length; i += 500) statuses.push(items.slice(i, i + 500).map(item => item.status));
  const meta = ask("import.summary", { format, skipped, id: id(), now: Date.now(), statuses },
    object({ ...summary, expires: num }));
  const key = previewKey(user, scope, meta.preview_id);
  return { key, record: { ...meta, user, scope, items }, preview: { ...meta, expires_at: new Date(meta.expires).toISOString() } };
}

const edit = object({ index: num, content: maybe(str), category: maybe(str) });
const learn = object({ category, content: str, confidence: num, pinned: maybe(bool), source_ref: str, source_service: oneOf("pulse") });

export function importSelection(db: SyncKvStorage, user: string, scope: string, body: Body) {
  const key = previewKey(user, scope, typeof body.preview_id === "string" ? body.preview_id : "");
  const { items = [], ...saved }: Partial<Preview> = db.get<Preview>(key) ?? {};
  const entries: Answer<typeof learn>[] = [];
  const selected = new Set<number>();
  const now = Date.now();
  const submitted = body.items;
  let start = 0;
  do {
    const edits = ask("import.authorize", {
      saved, user, scope, id: body.preview_id, now, size: items.length,
      items: Array.isArray(submitted) ? submitted.slice(start, start + 50) : submitted,
    }, list(edit));
    const rows = edits.map(edit => {
      const repeated = selected.has(edit.index);
      selected.add(edit.index);
      return { edit, repeated, saved: items[edit.index] };
    });
    entries.push(...ask("import.commit", { scope, id: saved.preview_id, source: saved.source, rows }, list(learn)));
    start += 50;
  } while (Array.isArray(submitted) && start < submitted.length);
  return { key, entries, skipped: selected.size - entries.length };
}
