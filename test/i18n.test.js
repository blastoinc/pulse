import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { catalogs, translate } from "../src/i18n/catalog.ts";
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  normalizeLanguage,
  languageFromAcceptLanguage,
} from "../src/i18n/languages.ts";
import {
  INTL_LOCALES,
  localeFor,
  atTimeWord,
} from "../src/i18n/locale-format.ts";
import {
  formatDate,
  formatTime,
  formatDateTime,
  formatRelativeTime,
} from "../src/i18n/datetime.ts";
import { ask, list, str } from "../src/blasto-runtime.ts";
import {
  section,
  stress,
  worksheet,
  opportunity,
} from "../src/research.ts";

const prompts = ask("research.prompts", {}, list(section));
const lenses = ask("research.lenses", {}, list(str));
const { en, es } = catalogs;
const placeholders = (value) => value.match(/{{?[^{}]+}}?/g)?.sort() ?? [];
test("complete bilingual catalogs with matching placeholders", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort());
  for (const key of Object.keys(en)) {
    assert.ok(en[key].trim() && es[key].trim(), key);
    assert.deepEqual(placeholders(en[key]), placeholders(es[key]), key);
  }
  assert.equal(translate("es", "ideas", { count: 5 }), "5 ideas");
  for (const lang of SUPPORTED_LANGUAGES) {
    for (const key of ["billing.lock", "billing.upsell", "billing.ended", "billing.evaluate", "billing.upgrade", "billing.choose"]) {
      assert.ok(catalogs[lang][key]);
      assert.doesNotMatch(catalogs[lang][key], /\$\s*\d/);
    }
    assert.match(catalogs[lang]["billing.upsell"], /Vibe/);
    assert.match(catalogs[lang]["billing.ended"], /Vibe/);
    assert.match(catalogs[lang]["billing.lock"], /Vibe/);
  }
});
test("Spanish copy uses formal usted and excludes long dashes", () => {
  const word = (list, prefix = String.raw`(?<![\p{L}\p{N}_])`) =>
    new RegExp(prefix + "(?:" + list.trim().split(/\s+/).join("|") + String.raw`)(?![\p{L}\p{N}_])`, "iu");
  const informal = word(`
    tú tu tus ti contigo tuyo tuya tuyos tuyas te puedes quieres tienes decides
    necesitas debes sabes haces eliges cambias cambiáis digas puedas quieras
    tengas hagas necesites suscribes olvidaste pegues desconectarte inténtalo
    pruébalo úsalo expórtalo
  `);
  // Check command positions, not descriptions like "Blasto Core usa la cuenta".
  const command = word(`
    identifica verifica planifica empieza comienza explora guarda abre revisa
    restablece usa elige selecciona incluye completa evita envía termina introduce
    deja crea realiza indica inicia comparte conecta configura haz marca compara
    interpreta filtra busca convierte delimita exporta recupera diagnostica vuelve
    solicita pide comprueba omite contacta instala escribe pon pulsa lee descubre
    conoce cambia añade agrega ejecuta conserva toma observa espera ahorra
  `, "^");
  // These can also be nouns or adjectives, as in "Prueba gratuita" and "activa".
  const ambiguous = word(
    "el la los las un una unos unas este esta esto su sus con sobre cómo ahora gratis Blasto",
    String.raw`^(?:prueba|descarga|consulta|pregunta|activa)\s+`,
  );

  // The catalog includes UI, email, assistant messages and all six Help articles.
  for (const [key, value] of Object.entries({ ...es, atTimeWord: atTimeWord("es") })) {
    const copy = value.normalize("NFC").replace(/\{\{?\w+\}?\}/g, "").trim();
    assert.doesNotMatch(copy, /[\u2013\u2014]/, key);
    assert.doesNotMatch(copy, informal, key);
    for (const phrase of copy.split(/(?:[.!?:,;¡¿·\n]\s*|\s[yeo]\s+)/iu)) {
      assert.doesNotMatch(phrase, command, key);
      assert.doesNotMatch(phrase, ambiguous, key);
    }
  }
});
test("UI, API, validation and research keys resolve in both catalogs", () => {
  function check(key) {
    for (const lang of SUPPORTED_LANGUAGES)
      assert.ok(Object.hasOwn(catalogs[lang], key), lang + " " + key);
  }
  for (const file of readdirSync("src", { recursive: true }).filter((f) =>
    f.endsWith(".ts"),
  )) {
    const source = readFileSync("src/" + file, "utf8");
    for (const match of source.matchAll(
      /\b(?:t\(\s*|(?:translate|Failure)\([^,]+,\s*)["']([^"']+)["']/g,
    ))
      check(match[1]);
    if (/^ui[./]/.test(file)) {
      assert.doesNotMatch(source, />(?!Blasto Pulse<)[A-Za-z][^<>\n]*<\//);
      assert.doesNotMatch(
        source,
        /\b(?:btn|field|notice|submit)\(\s*["'][A-Za-z]/,
      );
      assert.doesNotMatch(
        source,
        /\b(?:toLocale(?:Date|Time)?String|Intl\.DateTimeFormat)\s*\(\s*["'`]en\b/i,
      );
      assert.doesNotMatch(
        source,
        /["'`](?:Jan(?:uary)?|Sun(?:day)?|Mon(?:day)?)["'`]\s*,\s*["'`](?:Feb(?:ruary)?|Mon(?:day)?|Tue(?:sday)?)["'`]/i,
      );
    }
  }
  const o = opportunity({ title: "Example", problem: "Example" }, "test");
  for (const s of [...prompts, ...worksheet(o, {}).sections]) {
    check(s.label);
    if (s.id !== "scope") s.options.forEach(check);
  }
  [
    ...lenses,
    ...Object.keys(stress(o)),
    ...Object.keys(o.score).filter((k) => k !== "pulse_score"),
    "auto",
    "fast",
    "reasoning",
    "trial",
    "active",
    "expired",
    "unknown",
    "offline",
    "core",
  ].forEach(check);
});
test("BCP-47 negotiation and locale mappings", () => {
  assert.deepEqual(SUPPORTED_LANGUAGES, ["en", "es"]);
  assert.equal(DEFAULT_LANGUAGE, "en");
  assert.deepEqual(INTL_LOCALES, { en: "en-US", es: "es-ES" });
  for (const tag of ["ES", "es-419", "es-MX"])
    assert.equal(normalizeLanguage(tag), "es");
  assert.equal(normalizeLanguage("en-GB"), "en");
  assert.equal(normalizeLanguage("fr"), null);
  assert.equal(languageFromAcceptLanguage("fr, en;q=0.1, ES-mx;q=0.9"), "es");
  assert.equal(languageFromAcceptLanguage("es;q=0.5,en;q=0.5"), "es");
  assert.equal(languageFromAcceptLanguage("es;q=0,*"), null);
  assert.equal(localeFor("fr"), "en-US");
  assert.deepEqual(["en", "es"].map(atTimeWord), ["at", "a las"]);
});
test("localized instants, calendar dates, wall clocks and relative time", () => {
  const instant = "2026-07-19T17:05:00Z";
  const opts = { dateStyle: "long", timeStyle: "short", timeZone: "UTC" };
  for (const [lang, locale] of Object.entries(INTL_LOCALES)) {
    assert.equal(
      formatDateTime(instant, lang, opts),
      new Intl.DateTimeFormat(locale, opts).format(new Date(instant)),
    );
    assert.equal(formatDateTime("invalid", lang), "");
  }
  assert.match(formatDate("2026-07-19", "en", "long"), /July 19, 2026/);
  assert.match(formatDate("2026-07-19", "es", "long"), /19 de julio de 2026/);
  assert.match(formatTime("17:05", "en"), /5:05\sPM/);
  assert.equal(formatTime("17:05", "es"), "17:05");
  assert.notEqual(formatDateTime(instant, "en"), formatDateTime(instant, "es"));
  const yesterday = Date.now() - 86400000;
  assert.equal(formatRelativeTime(yesterday, "en"), "yesterday");
  assert.equal(formatRelativeTime(yesterday, "es"), "ayer");
});
