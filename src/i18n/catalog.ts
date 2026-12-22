import en from "./locales/en.json" with { type: "json" };
import es from "./locales/es.json" with { type: "json" };
import type { Language } from "./languages.ts";

export const catalogs = { en, es };
export function translate(
  lang: Language,
  key: string,
  vars: Record<string, string | number> = {},
) {
  return messageFor(catalogs[lang], key, vars);
}

// Shared with the inline script. Keep this function free of module bindings.
export function messageFor(
  messages: Record<string, string>,
  key: string,
  vars: Record<string, string | number> = {},
) {
  const message = Object.hasOwn(messages, key) ? messages[key] : key;
  return message.replace(/{{(\w+)}}/g, (_, name) => String(vars[name] ?? ""));
}
