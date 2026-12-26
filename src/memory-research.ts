// Only pass the display fields of sanitized entries to research. Prompt text,
// prefill, and personalized ordering never become part of a workspace record.
import { ask, flags, list, num, object, oneOf, pack, positions, str, bool } from "./blasto-runtime.ts";
import { fold } from "./help.ts";
import { translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import { autoLearn, type contextEntries } from "./system-context.ts";
import type { Config, Opportunity, User } from "./types.ts";

type Entries = ReturnType<typeof contextEntries>;

// Keep lists and packed text within the limits of a single WASI invocation.
function chunks<T>(rows: T[], weight: (row: T) => number = () => 1) {
  const batches: T[][] = [];
  let batch: T[] = [], size = 0;
  for (const row of rows) {
    const n = weight(row);
    if (batch.length && (batch.length >= 500 || size + n > 90000)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(row);
    size += n;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
function batches(entries: Entries) {
  return chunks(entries.map(({
    category, content, scope, active, status, required = false, pinned, updated_at, source_ref,
  }) => ({
    category, content, scope, active, status, required, pinned, source_ref, updated_at: new Date(updated_at).toISOString(),
    words: fold(content),
    phrase: content.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
      .replace(/[^\p{L}\p{N}.,;:!?]+/gu, " ").trim(),
  })), row => row.content.length * 4 + row.words.length + 200);
}
// Rank is a single lexicographic key from the rules shared across batches.
const byRank = (a: { rank: string }, b: { rank: string }) => a.rank === b.rank ? 0 : a.rank > b.rank ? -1 : 1;
const row = object({
  scope: oneOf("global", "user"), line: str, cost: num, rank: str, include: bool, key: str, exclude: str,
});

export function contextPrompt(
  entries: Entries, query: string, lang: Language,
  { origin, home, chosen, project, budget }: {
    origin?: string; home?: string; chosen?: string; project?: string; budget?: number;
  } = {},
) {
  const words = fold(query);
  const rows = batches(entries).flatMap(group => ask("research.notes", {
    query: words, entries: group, origin, home, chosen, project,
  }, list(row)));
  if (!rows.length) return "";
  const excluded = new Set(rows.map(item => item.exclude).filter(Boolean));
  const selected = rows.filter(item => item.include && !excluded.has(item.key)).sort(byRank);
  const global = selected.filter(item => item.scope === "global");
  const user = selected.filter(item => item.scope === "user");
  const company = translate(lang, "contextCompanyHeading");
  const personal = translate(lang, "contextPersonalHeading");
  const result = ask("research.budget", {
    company, personal, project, budget, global: chunks(global.map(item => item.cost)),
    user: chunks(user.map(item => item.cost)),
  }, object({ global: positions(global.length), user: positions(user.length) }));
  return [
    ...(result.global.length ? [company, ...result.global.map(i => global[i].line)] : []),
    ...(result.user.length ? [personal, ...result.user.map(i => user[i].line)] : []),
  ].join("\n");
}

export function researchPrefill(entries: Entries) {
  const fields = batches(entries).flatMap(group => ask("research.prefill", { entries: group }, list(object({
    name: oneOf("industry", "persona", "workflow"), value: str, rank: str,
  })))).sort(byRank);
  const prefill: Partial<Record<"industry" | "persona" | "workflow", string>> = {};
  for (const { name, value } of fields) prefill[name] ??= value;
  return prefill;
}

export function prioritized(entries: Entries, items: Opportunity[]) {
  if (!entries.length || items.length < 2) return items;
  const promoted = new Set<Opportunity>();
  const groups = batches(entries);
  const all = items.map(o => ({ item: o, text: fold([o.title, o.problem, o.target_customer, ...o.tags].join(" ")) }));
  for (const batch of chunks(all, row => row.text.length)) {
    const problems = batch.map(row => row.text);
    for (const group of groups) {
      const boost = ask("research.boost", { entries: group, problems }, flags(batch.length));
      for (let i = 0; i < boost.length; i++) if (boost[i]) promoted.add(batch[i].item);
    }
  }
  return [...items.filter(item => promoted.has(item)), ...items.filter(item => !promoted.has(item))];
}

export async function remember(
  db: SyncKvStorage, env: Config, user: User, action: "run" | "save" | "worksheet" | "send",
  id: string, data: object, { run, title, promoted }: { run?: string; title?: string; promoted?: unknown } = {},
) {
  const events = ask("research.learn", {
    action, id, data: pack(data), title, promoted, blocked: run && db.get("research-blocked:" + run),
  }, list(object({
    category: oneOf("interest", "project_learning"), content: str, source_ref: str,
  })));
  for (const event of events) await autoLearn(db, user, event, env);
}
