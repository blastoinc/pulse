import { localeFor } from "./locale-format.ts";

type Value = string | number | Date;
type Options = Intl.DateTimeFormatOptions;

// Self-contained so the embedded UI can use the same implementation.
export function formatLocalized(
  value: Value,
  locale: string,
  options: Options = { dateStyle: "medium", timeStyle: "short" },
) {
  if (value == null || value === "") return "";
  if (typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value)) {
    value += "T12:00:00Z";
    options = { ...options, timeStyle: undefined, timeZone: "UTC" };
  } else if (typeof value === "string" && /^\d\d:\d\d$/.test(value)) {
    value = "2000-01-01T" + value + ":00Z";
    options = { ...options, dateStyle: undefined, timeZone: "UTC" };
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(locale, options).format(date)
    : "";
}

export function formatDate(
  value: Value,
  lang: string,
  dateStyle: Options["dateStyle"] = "medium",
) {
  return formatLocalized(value, localeFor(lang), { dateStyle });
}
export function formatTime(
  value: Value,
  lang: string,
  timeFormat?: "12h" | "24h",
) {
  return formatLocalized(value, localeFor(lang), {
    timeStyle: "short",
    hour12: timeFormat ? timeFormat === "12h" : undefined,
  });
}
export function formatDateTime(value: Value, lang: string, options?: Options) {
  return formatLocalized(value, localeFor(lang), options);
}
export function formatRelativeTime(value: Value, lang: string) {
  const seconds = (new Date(value).getTime() - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return "";
  const fmt = new Intl.RelativeTimeFormat(localeFor(lang), { numeric: "auto" });
  for (const [unit, size] of [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ] as const)
    if (Math.abs(seconds) >= size)
      return fmt.format(Math.round(seconds / size), unit);
  return fmt.format(0, "second");
}
