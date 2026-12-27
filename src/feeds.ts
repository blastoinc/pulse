import {
  ask, bool, list, mapOf, nullable, num, object, oneOf, pack, str, urlFacts,
} from "./blasto-runtime.ts";
import { RulesFailure } from "./failure.ts";
import { fold } from "./help.ts";
import { render } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import type { FeedNote, PublicCitation, ResearchInput, Settings } from "./types.ts";

const citation = object({
  source: oneOf("hacker_news", "reddit", "github", "app_store"),
  title: str, snippet: str, author: str, timestamp: str, url: str, score: nullable(num),
});
const note = object({
  source: oneOf("hacker_news", "reddit", "github", "app_store"),
  kind: oneOf("timeout", "limited", "tooLarge", "failed", "empty"),
  text: object({ $t: str }),
});
const request = object({
  source: oneOf("hacker_news", "reddit", "github", "app_store"),
  url: str, timeout: num, max_bytes: num, headers: mapOf(str),
});
const plan = object({ fetch: bool, requests: list(request) });
const parsed = object({ items: list(citation), note: nullable(note) });
const collected = object({ items: list(citation), notes: list(note) });

type FeedRequest = {
  source: PublicCitation["source"];
  url: string;
  timeout: number;
  max_bytes: number;
  headers: Record<string, string>;
};

async function readBody(response: Response, max: number) {
  if (!response.body) return { error: "", body: "" };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return { error: "too_large" as const, body: "" };
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* The stream already closed. */ }
    throw error;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { error: "", body: new TextDecoder().decode(bytes) };
}

async function fetchOne(item: FeedRequest) {
  if (!ask("feeds.allow", { url: item.url, parsed: urlFacts(item.url) }, bool))
    return { source: item.source, status: 0, body: "", error: "failed" };
  try {
    const response = await fetch(item.url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(item.timeout),
      headers: item.headers,
    });
    const read = await readBody(response, item.max_bytes);
    return { source: item.source, status: response.status, ...read };
  } catch (error) {
    if (error instanceof RulesFailure) throw error;
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { source: item.source, status: 0, body: "", error: timeout ? "timeout" : "failed" };
  }
}

function parseReply(reply: { source: string; status: number; body: string; error: string }) {
  return ask("feeds.parse", reply, parsed);
}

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
  const replies = await Promise.all(planned.requests.map(fetchOne));
  const batches = [];
  for (const reply of replies) {
    if (reply.source === "app_store") {
      if (reply.error || reply.status < 200 || reply.status >= 300) {
        batches.push(parseReply(reply));
        continue;
      }
      const reviews = ask("feeds.reviews", { settings: pack(settings), body: reply.body }, plan);
      if (!reviews.fetch) {
        batches.push(parseReply({ ...reply, body: "{\"feed\":{}}" }));
        continue;
      }
      const pages = await Promise.all(reviews.requests.map(fetchOne));
      for (const page of pages) batches.push(parseReply(page));
      continue;
    }
    batches.push(parseReply(reply));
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
