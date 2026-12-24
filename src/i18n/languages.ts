import { ask, either, oneOf } from "../blasto-runtime.ts";

export const SUPPORTED_LANGUAGES = ["en", "es"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE = "en";

const language = either(oneOf(...SUPPORTED_LANGUAGES), oneOf(""));
const known = new Map<string, Language | null>();
// Tags and headers repeat, so keep the latest answers.
function cached(op: string, name: string, value: string) {
  const key = op + " " + value;
  let found = known.get(key);
  if (found === undefined) {
    found = ask(op, { [name]: value }, language) || null;
    if (known.size >= 100) known.clear();
    if (value.length <= 200) known.set(key, found);
  }
  return found;
}

export function normalizeLanguage(tag: unknown): Language | null {
  return typeof tag === "string" ? cached("language.normalize", "tag", tag) : null;
}

export function languageFromAcceptLanguage(header?: string | null): Language | null {
  return header ? cached("language.accept", "header", header) : null;
}
