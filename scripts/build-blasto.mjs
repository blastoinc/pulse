import { createHash } from "node:crypto";
import { existsSync, mkdirSync, chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const local = "/tmp/blasto-worker-port-compiler/target/release/blasto";
const compiler =
  process.env.BLASTO_BIN || (existsSync(local) ? local : "blasto");
const entry = "blasto/main.blasto";
const target = ["--target", "wasm32-wasip1"];
const output = "generated/blasto/program.wasm";
process.env.PATH = join(homedir(), ".cargo/bin") + delimiter + process.env.PATH;

function run(...args) {
  const result = spawnSync(compiler, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// CI checks the source and module pair without a Rust toolchain.
const manifest = "generated/blasto/checksums.txt";
function checksums() {
  const sources = readdirSync("blasto").filter(name => name.endsWith(".blasto")).sort();
  return [...sources.map(name => "blasto/" + name), output].map(file =>
    createHash("sha256").update(readFileSync(file)).digest("hex") + "  " + file + "\n"
  ).join("");
}

if (process.argv.includes("--check")) {
  if (readFileSync(manifest, "utf8") !== checksums())
    throw new Error("Blasto files changed. Run npm run build:blasto and commit generated/blasto.");
} else if (process.argv.includes("--test-only")) {
  run("test", entry);
  run("test", entry, ...target);
} else {
  mkdirSync("generated/blasto", { recursive: true });
  run("build", entry, ...target, "--release", "-o", output);
  chmodSync(output, 0o644);
  writeFileSync(manifest, checksums());
}
