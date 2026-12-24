import { translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import type { Body } from "./types.ts";

// Release stamp for the help snapshot shipped in this Worker.
export const appVersion = "2026-12-24.5";
const ids = ["start", "core", "signals", "worksheets", "apps", "support"];

export function articles(language: Language) {
  return ids.map((id) => {
    const prefix = "doc." + id + ".";
    const field = (name: string) => translate(language, prefix + name);
    return {
      id,
      title: field("title"),
      category: field("category"),
      summary: field("summary"),
      body: field("body"),
      keywords: field("keywords").split(", "),
    };
  });
}

const stop = new Set(
  ("a an and are as at be by can do does for from how i in is it my of on or " +
    "the this to what where with you your al como con cual de del donde el en " +
    "es esta la las lo los me mi o para por puedo que se su un una y").split(" "),
);
export function tokens(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .split(/[^\p{L}\p{N}]+/u).filter((term) => term && !stop.has(term));
}

export function retrieve(language: Language, query: string) {
  const terms = [...new Set(tokens(query))];
  const index = articles(language).map((article) => {
    const { title, category, summary, body, keywords } = article;
    const words = tokens([title, title, title, category, summary, body, ...keywords].join(" "));
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { article, counts, length: words.length, score: 0 };
  });
  const n = index.length;
  const average = index.reduce((sum, row) => sum + row.length, 0) / n;
  const k = 1.2, b = 0.75;
  for (const term of terms) {
    const df = index.filter((row) => row.counts.has(term)).length;
    if (!df) continue;
    const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
    for (const row of index) {
      const tf = row.counts.get(term) ?? 0;
      const norm = k * (1 - b + b * row.length / average);
      row.score += idf * tf * (k + 1) / (tf + norm);
    }
  }
  index.sort((a, b) => b.score - a.score);
  const matches = index.filter((row) => row.score >= 0.3);
  return (matches.length ? matches.slice(0, 6) : index.slice(0, 3))
    .map((row) => row.article);
}

export function helpRequest(body: Body, language: Language) {
  const { messages: raw, platform = "web", page = "" } = body;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 24 ||
      (platform !== "web" && platform !== "mobile" && platform !== "desktop") ||
      typeof page !== "string" || page.length > 4000) return null;
  const messages: { role: "user" | "assistant"; content: string }[] = [];
  for (const item of raw) {
    if (!item || (item.role !== "user" && item.role !== "assistant") ||
        typeof item.content !== "string") return null;
    const content = item.content.trim();
    if (!content || content.length > 4000) return null;
    messages.push({ role: item.role, content });
  }
  const last = messages[messages.length - 1];
  if (last.role !== "user") return null;
  return {
    product: "pulse", messages, language, platform, page: page.trim(),
    docs: retrieve(language, last.content),
  };
}

export type HelpRequest = NonNullable<ReturnType<typeof helpRequest>>;

export function excerpts({ language, docs }: HelpRequest) {
  return {
    answer: [
      translate(language, "helpFallback"),
      ...docs.map((doc) => doc.title + "\n" + doc.body.split("\n")[0]),
    ].join("\n\n"),
    ai_configured: false, provider: null, model: null,
  };
}
