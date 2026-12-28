import {
  ask, bool, call, list, maybe, nullable, num, object, oneOf, pack, str,
} from "./blasto-runtime.ts";
import { fold } from "./help.ts";
import { render } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import type { FeedNote, PublicCitation, ResearchInput, Settings } from "./types.ts";

export const feedSource = oneOf("hacker_news", "reddit", "github", "app_store", "stack_overflow", "federal_register");
const citation = object({
  source: feedSource,
  title: str, snippet: str, author: str, timestamp: str, url: str, score: nullable(num),
});
const note = object({
  source: feedSource,
  kind: oneOf("timeout", "limited", "tooLarge", "failed", "empty"),
  text: object({ $t: str }),
});
const request = object({ source: feedSource, url: str });
type FeedRequest = { source: PublicCitation["source"]; url: string };
const plan = object({ fetch: bool, requests: list(request) });
// The App Store search answers with the review pages to read next.
const page = object({ items: list(citation), note: nullable(note), requests: maybe(list(request)) });
const collected = object({ items: list(citation), notes: list(note) });

/** What the research is about, for the rules that match sources to topics. */
export const topicOf = (r: ResearchInput) => fold([r.industry, r.persona, r.workflow].join(" "));

/** Fetch the public feeds that suit the research topic. */
export async function collectFeeds(settings: Settings, input: ResearchInput, lang: Language) {
  const planned = ask("feeds.plan", {
    settings: pack(settings), industry: input.industry, persona: input.persona, workflow: input.workflow,
    topic: topicOf(input),
  }, plan);
  if (!planned.fetch || planned.requests.length === 0)
    return { items: [] as PublicCitation[], notes: [] as FeedNote[] };
  const readAll = (requests: FeedRequest[]) =>
    Promise.all(requests.map(item => call("feeds.read", item, page)));
  const batches = [];
  for (const { requests, ...batch } of await readAll(planned.requests)) {
    if (requests) for (const { items, note } of await readAll(requests)) batches.push({ items, note });
    else batches.push(batch);
  }
  const found = ask("feeds.collect", { batches }, collected);
  return {
    items: found.items,
    notes: found.notes.map((item) => ({
      source: item.source, kind: item.kind, text: render(lang, item.text),
    })),
  };
}

export function attachCitations<T extends object>(project: T, citations: PublicCitation[]) {
  return ask("feeds.attach", { project: pack(project), citations }, object({
    citations: list(citation),
  })).citations;
}
