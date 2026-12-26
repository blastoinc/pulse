import {
  ask, bool, constant, copy, list, nullable, object, oneOf, pack, positions, str,
} from "./blasto-runtime.ts";
import { render } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import type { Body } from "./types.ts";

// Release stamp for the help snapshot shipped in this Worker.
export const appVersion = constant("help.version", str);
const articleCopy = list(object({ id: str, title: copy, category: copy, summary: copy, body: copy, keywords: copy }));

export function articles(language: Language) {
  return constant("help.articles", articleCopy).map(({ id, title, category, summary, body, keywords }) => ({
    id,
    title: render(language, title),
    category: render(language, category),
    summary: render(language, summary),
    body: render(language, body),
    keywords: render(language, keywords).split(", "),
  }));
}

// Blasto has no Unicode tables, so the host lowercases words and removes accents.
export const fold = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function tokens(text: string) {
  return ask("help.tokens", { words: fold(text) }, list(str));
}

export function retrieve(language: Language, query: string) {
  const all = articles(language);
  return ask("help.rank", {
    query: fold(query),
    // A title match counts three times.
    docs: all.map(({ title, category, summary, body, keywords }) =>
      fold([title, title, title, category, summary, body, ...keywords].join(" "))),
  }, positions(all.length)).map(index => all[index]);
}

const conversation = object({
  product: oneOf("pulse"), language: oneOf("en", "es"), platform: oneOf("web", "mobile", "desktop"), page: str, query: str,
  messages: list(object({ role: oneOf("user", "assistant"), content: str })),
});

export function helpRequest({ messages, platform, page }: Body, language: Language) {
  const found = ask("help.input", {
    language, platform, page, messages: Array.isArray(messages) ? messages.map(pack) : null,
  }, nullable(conversation));
  if (!found) return null;
  const { query, ...request } = found;
  return { ...request, docs: retrieve(language, query) };
}

export type HelpRequest = NonNullable<ReturnType<typeof helpRequest>>;

/** The reply to a question: Core's answer, or excerpts from the articles. */
export function helpAnswer({ language, docs }: HelpRequest, answer: object | null) {
  const view = ask("help.answer", { language, answer: pack(answer), docs: docs.map(pack) }, object({
    ok: bool, service: str, product: str, language: str, answer: copy, ai_configured: bool,
    provider: nullable(str), model: nullable(str),
    citations: list(object({ id: str, title: str, category: str })),
  }));
  return { ...view, answer: render(language, view.answer) };
}
