import { DEFAULT_LANGUAGE, normalizeLanguage } from "./languages.ts";

export const INTL_LOCALES = { en: "en-US", es: "es-ES" } as const;
export const localeFor = (lang: string) =>
  INTL_LOCALES[normalizeLanguage(lang) ?? DEFAULT_LANGUAGE];
export const atTimeWord = (lang: string) =>
  normalizeLanguage(lang) === "es" ? "a las" : "at";
