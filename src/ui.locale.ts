import type { Language } from "./i18n/languages.ts";

// The inline page script embeds this function, where the Blasto module is not
// available. The server uses normalizeLanguage in src/i18n/languages.ts.
export function normalizeLanguage(tag: unknown): Language | null {
  if (typeof tag !== "string") return null;
  const primary = tag.trim().toLowerCase().split("-")[0];
  return primary === "en" || primary === "es" ? primary : null;
}
