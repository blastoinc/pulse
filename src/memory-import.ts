// Binary and JSON transport for the Blasto importer. Nothing in this module
// writes to memory, sends an upload to a peer or extracts files to disk.
import {
  ask, bool, constant, flags, list, maybe, nullable, num, object, oneOf, str, yes, type Answer,
} from "./blasto-runtime.ts";
import { Failure, RulesFailure } from "./failure.ts";
import { id, type Body } from "./types.ts";

const limits = () => constant("import.limits", object({ transport: num, json: num }));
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

// Read the structure of a ZIP file and inflate its members. Blasto decides from
// these facts whether the archive is acceptable and which members to read.
// Sizes come from the directory, so streaming writers with data descriptors
// work. The output of each member stays within its declared size.
async function* unzip(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const name = (at: number, size: number) => utf8.decode(new Uint8Array(buffer, at, size));
  let end = buffer.byteLength - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== buffer.byteLength)) end--;
  const found = end >= min;
  const start = found ? u32(end + 16) : 0;
  const { count } = ask("import.archive", {
    found, end, start, ...(found && { disk: u32(end + 4), here: u16(end + 8), count: u16(end + 10), size: u32(end + 12) }),
  }, object({ count: num }));
  const entries = [];
  let offset = start, expanded = 0;
  for (let i = 0; i < count; i++) {
    const filename = name(offset + 46, u16(offset + 28));
    const next = offset + 46 + u16(offset + 28) + u16(offset + 30) + u16(offset + 32);
    entries.push({ filename, signature: u32(offset), disk: u16(offset + 34), size: u32(offset + 24), local: u32(offset + 42),
      method: u16(offset + 10), compressed: u32(offset + 20), checksum: u32(offset + 16), next });
    offset = next;
  }
  const batches = [];
  for (let i = 0; i < count; i += 100) {
    const rows = entries.slice(i, i + 100);
    const members = rows.map(({ signature, disk, size, next, filename }) => ({
      signature, disk, size, next, name: filename.replaceAll("\0", "/../") }));
    const { read, total } = ask("import.members", { members, end, expanded, last: i + 100 >= count },
      object({ read: flags(rows.length), total: num }));
    expanded = total;
    batches.push(rows.filter((_, j) => read[j]));
  }
  for (const batch of batches) {
    if (!batch.length) continue;
    ask("import.locals", { start, members: batch.map(({ filename, local, method, compressed }) => ({
      signature: u32(local), flags: u16(local + 6), method, local_method: u16(local + 8),
      same: name(local + 30, u16(local + 26)) === filename,
      stop: local + 30 + u16(local + 26) + u16(local + 28) + compressed,
    })) }, yes);
    let ready: { filename: string; bytes: Uint8Array<ArrayBuffer>; size: number; checksum: number }[] = [], held = 0;
    for (const [i, { filename, size, local, method, compressed, checksum }] of batch.entries()) {
      const packed = new Uint8Array(buffer, local + 30 + u16(local + 26) + u16(local + 28), compressed);
      const bytes = method === 0 ? packed :
        await bounded(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw")), size);
      ready.push({ filename, bytes, size, checksum });
      held += bytes.length;
      if (held < 1048576 && i < batch.length - 1) continue;
      ask("import.contents", { members: ready.map(({ bytes, size, checksum }) => ({
        size, length: bytes.length, checksum, actual: crc32(bytes), head: [...bytes.subarray(0, 4)].join(" "),
      })) }, yes);
      for (const { filename, bytes } of ready) yield { filename, text: utf8.decode(bytes) };
      ready = [];
      held = 0;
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

const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

// Send complete lines where possible. Oversize lines use the same Blasto
// framing rule to carry unfinished sentences and private key blocks. Text
// inside a JSON export also has a limit in bytes, because escaping and other
// alphabets need several bytes for one character.
function* textBatches(text: string, limit = Infinity) {
  const lines = text.replace(/\r\n?/g, "\n");
  const shape = object({ value: str, inside: bool, tail: str });
  let start = 0;
  let frame: Answer<typeof shape> = { value: "", inside: false, tail: "" };
  do {
    let end = start, size = 2;
    const room = () => Math.max(256, limit - (limit < Infinity ? bytesOf(frame.tail) : 0));
    for (let i = 0; i < 200 && end < lines.length; i++) {
      const next = lines.indexOf("\n", end);
      const after = next < 0 ? lines.length : next + 1;
      if (end > start && after - start > 16384) break;
      if (limit < Infinity) {
        size += bytesOf(lines.slice(end, after)) - 2;
        if (end > start && size > room()) break;
      }
      end = after;
    }
    if (!start && end === lines.length && end <= 16384 && size <= limit) {
      yield lines;
      return;
    }
    while (start < end) {
      let stop = Math.min(start + 16384, end);
      while (limit < Infinity && stop - start > 256 && bytesOf(lines.slice(start, stop)) > room())
        stop = start + ((stop - start) >> 1);
      if (stop < end && /[\ud800-\udbff]/.test(lines[stop - 1])) stop--;
      frame = ask("import.frame", {
        value: lines.slice(start, stop), more: stop < end, inside: frame.inside, tail: frame.tail,
      }, shape);
      if (frame.value) yield frame.value;
      start = stop;
    }
  } while (start < lines.length);
}

const batching = () => constant("import.batches", object({
  bytes: num, rows: num, context: list(str), collections: list(str), deciding: list(str),
}));

// The rules also bound how many entries one call may hold, at any depth, so
// each entry counts for at least its share of the batch. Never less than the
// size in bytes, so a piece that fits by weight also fits by bytes.
function weightOf(value: unknown, share: number, depth = 0): number {
  if (!value || typeof value !== "object" || depth > 40) return bytesOf(value);
  if (Array.isArray(value))
    return value.reduce((sum: number, item) => sum + Math.max(weightOf(item, share, depth + 1) + 1, share), 2);
  const fields = Object.entries(value), least = fields.length > 32 ? share : 0;
  return fields.reduce((sum, [key, item]) =>
    sum + Math.max(bytesOf(key) + 2 + weightOf(item, share, depth + 1), least), 2);
}

// Partition large JSON collections without interpreting their text. Every
// piece fits the limit of one rule call, the fields around it included. Fields
// that give a message its meaning, like its author, go with each piece. All
// other content is sent exactly once, so no memory shows up twice.
function* jsonBatches(data: unknown, limit = batching().bytes, collection = false, depth = 0): Generator<unknown> {
  const { bytes, rows, context, collections, deciding } = batching();
  const weigh = (value: unknown) => weightOf(value, bytes / rows);
  if (depth > 32 || limit < 2048) refuse("large");
  const fields = data && typeof data === "object" && !Array.isArray(data) ? Object.entries(data) : [];
  if (weigh(data) <= limit && (Array.isArray(data) ? data.length : fields.length) <= rows) {
    yield data;
    return;
  }
  if (typeof data === "string") {
    yield* textBatches(data, limit);
    return;
  }
  if (!data || typeof data !== "object") refuse("large");
  // The rules say which fields only repeat another one.
  if (!collection && !Array.isArray(data)) {
    const omitted = ask("import.omitted", Object.fromEntries(fields.filter(([key]) => deciding.includes(key))
      .map(([key, value]) => [key, !value ? "empty" : typeof value === "string" ? "string" : "other"])), list(str));
    const kept = fields.filter(([key]) => !omitted.includes(key));
    if (kept.length < fields.length) {
      yield* jsonBatches(Object.fromEntries(kept), limit, false, depth + 1);
      return;
    }
  }
  // Two brackets around the piece, and a comma after each part of it.
  if (Array.isArray(data)) {
    let batch: unknown[] = [], size = 2;
    for (const item of data) {
      const n = Math.max(weigh(item) + 1, bytes / rows);
      if (batch.length && (batch.length >= rows || size + n > limit)) {
        yield batch;
        batch = [];
        size = 2;
      }
      if (n + 2 > limit) {
        for (const child of jsonBatches(item, limit - 3, false, depth + 1)) yield [child];
      } else {
        batch.push(item);
        size += n;
      }
    }
    if (batch.length) yield batch;
    return;
  }
  const all = fields.map(([key, value]) => {
    const name = bytesOf(key) + 2;
    return { key, value, name, size: name + weigh(value) };
  });
  type Field = typeof all[number];
  const total = (some: Field[]) => some.reduce((sum, field) => sum + field.size, 0);
  const build = (some: Field[]) => Object.fromEntries(some.map(({ key, value }) => [key, value]));
  const around = collection ? [] : all.filter(({ key, size }) => context.includes(key) && size <= 2000);
  const base = 2 + total(around);
  const groups: Field[][] = [], heavy: Field[] = [];
  let group: Field[] = [], size = base;
  function* split(field: Field, extra: Field[] = []) {
    const { key, value, name } = field;
    for (const child of jsonBatches(value, limit - base - total(extra) - name, collections.includes(key), depth + 1)) {
      yield { ...build(around), ...build(extra), [key]: child };
      extra = [];
    }
  }
  for (const field of all) {
    if (around.includes(field)) continue;
    const large = base + field.size > limit;
    if (group.length && (large && collection || !large && (around.length + group.length >= rows || size + field.size > limit))) {
      groups.push(group);
      group = [];
      size = base;
    }
    // A collection keeps its order, which is the order of the conversation.
    if (large && collection) {
      for (const done of groups.splice(0)) yield build(done);
      yield* split(field);
    } else if (large) heavy.push(field);
    else {
      group.push(field);
      size += field.size;
    }
  }
  if (group.length) groups.push(group);
  if (collection) {
    for (const done of groups) yield build(done);
    return;
  }
  // Start with the largest field, because the first piece shows the format.
  // A few small fields fit beside it and need no piece of their own.
  const beside = heavy.length && groups.length === 1 && total(groups[0]) <= 4000 ? groups.pop()! : [];
  heavy.sort((a, b) => b.size - a.size);
  for (const [i, field] of heavy.entries()) yield* split(field, i ? [] : beside);
  groups.sort((a, b) => Math.max(...b.map(field => field.size)) - Math.max(...a.map(field => field.size)));
  for (const done of groups) yield { ...build(around), ...build(done) };
}

// One call prepares a limited number of statements. Divide a longer text where
// a line ends, or a sentence in a very long line, and carry private key blocks
// that are still open into the next piece.
const maxUnits = 900;
const unitsOf = (text: string) => (text.match(/[\n.!?]/g)?.length ?? 0) + 1;
function* statements(content: string) {
  if (unitsOf(content) <= maxUnits) {
    yield { content, divided: false };
    return;
  }
  const text = content.replace(/\r\n?/g, "\n"), mark = /[\n.!?]/g;
  const shape = object({ value: str, inside: bool, tail: str });
  let inside = false, open = false;
  for (let start = 0, end; start < text.length; start = end) {
    mark.lastIndex = end = start;
    for (let i = 1; i < maxUnits && end < text.length; i++) end = mark.exec(text) ? mark.lastIndex : text.length;
    const first = text.indexOf("\n", start) + 1 || text.length;
    const last = text.lastIndexOf("\n", end - 1) + 1;
    const middle = open;
    open = false;
    // Finish a divided line on its own, so the lines after it stay whole.
    if (middle && first <= end) end = first;
    else if (end < text.length && last > start) end = last;
    else if (end < text.length) {
      const sentences = [...text.slice(start, end).matchAll(/[.!?](?=\s)/g)];
      const next = text.slice(end - 1).search(/\n|[.!?](?=\s)/);
      end = sentences.length ? start + sentences.at(-1)!.index + 1 : next < 0 ? text.length : end + next;
      open = end < first;
    }
    const frame: Answer<typeof shape> =
      ask("import.frame", { value: text.slice(start, end), more: false, inside, tail: "" }, shape);
    inside = frame.inside;
    if (frame.value) yield { content: frame.value, divided: middle || open };
  }
}

const category = oneOf("background", "interest", "preference", "convention", "project_learning", "goal");
const formatName = oneOf("chatgpt_export", "chatgpt_memory", "claude", "cursor", "blasto", "text", "markdown", "json");
const part = object({ content: str, category: str, conversation: bool, pinned: bool, company: bool, divided: bool });
const parsed = object({ format_detected: formatName, skipped: num, parts: list(part) });
const prepared = object({
  content: str, category, confidence: num, pinned: bool, company: bool, redacted: bool, dropped: bool, contact: bool,
});
const candidateFields = {
  index: num, candidate_id: str, category, content: str, pinned: bool, confidence: num, duplicate_of: nullable(str),
  selected: bool, status: oneOf("new", "duplicate", "forgotten_before", "secret_removed", "dropped_secret"),
  redactions: list(oneOf("contact", "secret")), note: maybe(oneOf("personal_only")),
};
const candidate = object(candidateFields);
const legacyCandidate = object({ ...candidateFields,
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

/** Saves a review, or removes it once it was used. */
export function storePreview(db: Pick<SyncKvStorage, "put" | "delete">, key: string, record?: Preview) {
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
  let format: string | undefined, known = false, skipped = 0, size = 0;
  // Screen the parts of many small files and batches together.
  let waiting: Answer<typeof part>[] = [], lines = 0, weight = 0;
  const review = () => {
    if (!waiting.length) return;
    const batch = ask("import.prepare", { scope, parts: waiting }, object({ rows: list(prepared), skipped: num }));
    waiting = [];
    lines = weight = 0;
    skipped += batch.skipped;
    for (let j = 0; j < batch.rows.length; j += 250) {
      const rows = batch.rows.slice(j, j + 250);
      const matches = rows.map(row => {
        const old = match(row);
        return old && { id: old.id, active: old.active };
      });
      const reviewed = ask("import.review", { rows, matches, admin, start: items.length, size }, list(candidate));
      if (reviewed.length !== rows.length) throw new RulesFailure();
      size += encoder.encode(JSON.stringify(reviewed)).length;
      items.push(...reviewed);
    }
  };
  for await (const doc of documents(body)) {
    let data: unknown = doc.text;
    if (/^\s*[\[{]/.test(doc.text)) {
      try { data = JSON.parse(doc.text); } catch { /* Let the format rule validate prose. */ }
    }
    const batches = typeof data === "string" ? textBatches(data) : jsonBatches(data);
    let hint = doc.format, continued = false;
    for (const data of batches) {
      const result = ask("import.parse", { format: hint, filename: doc.filename, data, continued }, parsed);
      hint = result.format_detected;
      continued = true;
      // The first piece with text names the format.
      if (!known) format = result.format_detected;
      known ||= result.parts.length > 0;
      skipped += result.skipped;
      for (const whole of result.parts) for (const piece of statements(whole.content)) {
        const row = { ...whole, ...piece }, units = unitsOf(piece.content), n = bytesOf(row);
        if (waiting.length >= 100 || lines + units > maxUnits || weight + n > 200000) review();
        waiting.push(row);
        lines += units;
        weight += n;
      }
    }
  }
  review();
  const statuses = [];
  for (let i = 0; i < items.length; i += 500) statuses.push(items.slice(i, i + 500).map(item => item.status));
  const meta = ask("import.summary", { format, size, skipped, id: id(), now: Date.now(), statuses },
    object({ ...summary, expires: num }));
  const key = previewKey(user, scope, meta.preview_id);
  const candidates = [];
  for (let i = 0; i < items.length; i += 500)
    candidates.push(...ask("import.legacy", { items: items.slice(i, i + 500) }, list(legacyCandidate)));
  return {
    key, record: { ...meta, user, scope, items }, lists: { items, candidates },
    preview: { ...meta, expires_at: new Date(meta.expires).toISOString() },
  };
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
