export const SUPPORTED_LANGUAGES = ["en", "es"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE = "en";

export function normalizeLanguage(tag: unknown): Language | null {
  if (typeof tag !== "string") return null;
  const primary = tag.trim().toLowerCase().split("-")[0];
  return primary === "en" || primary === "es" ? primary : null;
}

export function languageFromAcceptLanguage(header?: string | null) {
  let best: Language | null = null,
    weight = 0;
  for (const part of header?.split(",") ?? []) {
    const [tag, ...params] = part.split(";");
    const lang = normalizeLanguage(tag);
    const q = params.find((p) => /^\s*q\s*=/i.test(p));
    const score = q ? Number(q.slice(q.indexOf("=") + 1)) : 1;
    if (lang && score > weight && score <= 1) {
      best = lang;
      weight = score;
    }
  }
  return best;
}
