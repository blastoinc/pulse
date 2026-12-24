import en from "./locales/en.json" with { type: "json" };
import es from "./locales/es.json" with { type: "json" };
import type { Copy } from "../blasto-runtime.ts";
import type { Language } from "./languages.ts";

export const catalogs = { en, es };
export function translate(
  lang: Language,
  key: string,
  vars: Record<string, string | number> = {},
) {
  return messageFor(catalogs[lang], key, vars);
}

/** Render copy that Blasto chose. Text from users is never read as a template. */
export function render(
  lang: Language,
  value: Copy,
  vars: Record<string, string | number> = {},
): string {
  if (typeof value === "string") return value;
  if ("$join" in value) return value.$join.map(item => render(lang, item, vars)).join("");
  const own = Object.entries(value.vars ?? {}).map(([name, item]) =>
    [name, typeof item === "number" ? item : render(lang, item, vars)]);
  return translate(lang, value.$t, { ...vars, ...Object.fromEntries(own) });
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
