import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";

const compiler = process.env.BLASTO_BIN || "blasto";
const entry = "blasto/main.blasto";
const target = ["--target", "wasm32-wasip1"];
// The compiled rules, the host that sends their requests to other services and the
// connections that Node.js opens for them.
const outputs = ["host.d.mts", "host.mjs", "node.d.mts", "node.mjs", "program.wasm"].map(name => "generated/blasto/" + name);
process.env.PATH = join(homedir(), ".cargo/bin") + delimiter + process.env.PATH;

function run(...args) {
  const result = spawnSync(compiler, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// The compiler follows imports from main.blasto. Check the shipped module
// as well as the source manifest so an unlinked rule file cannot pass CI.
async function checkContext() {
  const { ask, oneOf, invoke } = await import("../src/blasto-runtime.ts");
  if (invoke("route", "/api/context/system") !== "memory") throw new Error("Missing System Context route");
  ask("memory.topic", { category: "convention", words: "always use utc for logs" }, oneOf("utc"));
}

// CI checks the source and module pair without a Rust toolchain.
const manifest = "generated/blasto/SHA256SUMS";
function checksums() {
  const sources = readdirSync("blasto").filter(name => name.endsWith(".blasto")).sort();
  return [...sources.map(name => "blasto/" + name), ...outputs].map(file =>
    createHash("sha256").update(readFileSync(file)).digest("hex") + "  " + file + "\n"
  ).join("");
}

if (process.argv.includes("--check")) {
  if (readFileSync(manifest, "utf8") !== checksums())
    throw new Error("Blasto files changed. Run npm run build:blasto and commit generated/blasto.");
  await checkContext();
} else if (process.argv.includes("--test-only")) {
  run("test", entry);
  run("test", entry, ...target);
} else {
  mkdirSync("generated/blasto", { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "pulse-blasto-"));
  try {
    run("build", entry, "--emit=worker-module", "--release", "-o", join(scratch, "built"));
    for (const output of outputs) {
      copyFileSync(join(scratch, "built", basename(output)), output);
      chmodSync(output, 0o644);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  await checkContext();
  writeFileSync(manifest, checksums());
}
