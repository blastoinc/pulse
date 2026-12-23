import { copyFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import ts from "typescript";
import { translate } from "../src/i18n/catalog.ts";
import { normalizeLanguage } from "../src/i18n/languages.ts";
import { databaseOptions } from "../src/storage_options.ts";

const workers = {
  hyperdrive: {
    main: "src/hyperdrive.ts", list: "hyperdrive", id: /^[0-9a-f]{32}$/i,
    // Cached reads can be stale, which is unsafe for sessions and permissions.
    create: name => `npx wrangler hyperdrive create ${name} --caching-disabled ` +
      '--connection-string="mysql://USER:PASSWORD@HOST:3306/DATABASE"',
    entry: id => ({ binding: "HYPERDRIVE", id }),
  },
  d1: {
    main: "src/index.ts", list: "d1_databases", id: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    create: name => `npx wrangler d1 create ${name}`,
    entry: (id, name) => ({ binding: "DB", database_name: name, database_id: id }),
  },
};

// Edit single values so comments and unrelated settings survive.
function setKey(text, key, value) {
  const file = ts.parseJsonText("wrangler.jsonc", text);
  const { properties } = file.statements[0].expression;
  const json = JSON.stringify(value);
  const existing = properties.find(property => property.name.text === key)?.initializer;
  if (existing) return text.slice(0, existing.getStart(file)) + json + text.slice(existing.end);
  const { end } = properties[properties.length - 1];
  return text.slice(0, end) + `,\n  ${JSON.stringify(key)}: ${json}` + text.slice(end);
}

export function configureWorker(text, database, id, name = "blasto-pulse") {
  const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
  if (error) throw Error("Invalid wrangler.jsonc");
  const { main, list, entry } = workers[database];
  const added = entry(id, name);
  const bindings = config[list] ?? [];
  const previous = bindings.find(item => item.binding === added.binding);
  text = setKey(text, "main", main);
  text = setKey(text, "vars", { ...config.vars, STORAGE_BACKEND: database });
  text = setKey(text, list, [...bindings.filter(item => item !== previous), { ...previous, ...added }]);
  const flags = config.compatibility_flags ?? [];
  if (database === "hyperdrive" && !flags.includes("nodejs_compat"))
    text = setKey(text, "compatibility_flags", [...flags, "nodejs_compat"]);
  return text;
}

export function configureNode(text) {
  const setting = "STORAGE_BACKEND=mysql";
  return /^STORAGE_BACKEND=/m.test(text)
    ? text.replace(/^STORAGE_BACKEND=.*$/m, setting)
    : text.replace(/\n?$/, "\n") + setting + "\n";
}

async function main() {
  const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "";
  const lang = normalizeLanguage(locale.split(".")[0].replace("_", "-")) ?? "en";
  const t = (key, vars) => translate(lang, key, vars);
  const usage = () => { console.error(t("cli.usage")); process.exit(1); };
  let args;
  try {
    args = parseArgs({ options: {
      database: { type: "string" }, id: { type: "string" },
      name: { type: "string", default: "blasto-pulse" }, "self-hosted": { type: "boolean" },
    } }).values;
  } catch { usage(); }
  let { database, id } = args, node = args["self-hosted"];
  if ((database && !Object.hasOwn(workers, database)) || (node && database === "d1") ||
      !/^[\w-]+$/.test(args.name)) usage();

  const terminal = process.stdin.isTTY && createInterface({ input: process.stdin, output: process.stdout });
  const ask = question => terminal ? terminal.question(question) : usage();
  async function choose(title, options) {
    console.log("\n" + title);
    options.forEach((option, i) => console.log(`  ${i + 1}) ${option}`));
    for (;;) {
      const index = Number((await ask(t("cli.choice"))).trim() || 1) - 1;
      if (options[index]) return index;
    }
  }
  if (!database) {
    const index = node ? 0 : await choose(t("cli.database"), databaseOptions.map(option => {
      const label = "database." + option.id, hint = label + ".hint";
      return t(label) + (option.recommended ? ` (${t("recommended")})` : "") + ". " + t(hint);
    }));
    database = databaseOptions[index].id;
  }
  if (database === "hyperdrive" && node === undefined && !id)
    node = await choose(t("cli.target"), [t("cli.worker"), t("cli.node")]) === 1;

  let file, setting;
  if (node) {
    file = ".env";
    setting = "STORAGE_BACKEND=mysql";
    if (!existsSync(file)) {
      copyFileSync(".env.example", file);
      chmodSync(file, 0o600);
    }
    writeFileSync(file, configureNode(readFileSync(file, "utf8")));
  } else {
    const worker = workers[database];
    if (!id) {
      console.log("\n" + t("cli.create") + "\n  " + worker.create(args.name));
      id = (await ask(t("cli.id"))).trim();
    }
    if (!worker.id.test(id)) {
      console.error(t("cli.invalidId"));
      process.exit(1);
    }
    file = "wrangler.jsonc";
    setting = "STORAGE_BACKEND=" + database;
    writeFileSync(file, configureWorker(readFileSync(file, "utf8"), database, id, args.name));
  }
  terminal?.close?.();
  console.log("\n" + t("cli.saved", { file, setting }));
  console.log(t(node ? "cli.nextNode" : "cli.nextWorker", { file }));
  console.log(t("databaseNotice"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
