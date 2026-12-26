import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

function verifyDockerfile() {
  const stages = readFileSync("Dockerfile", "utf8")
    .replace(/^\s*#.*\n/gm, "")
    .replace(/\\\r?\n/g, " ")
    .split(/^(?=FROM\s)/im)
    .filter(stage => /^FROM\s/i.test(stage))
    .map(stage => stage.trim().split(/\s*\n\s*/));
  assert.ok(stages.length > 1, "Dockerfile must use a multi-stage build");

  const runtime = stages.pop();
  const builds = new Map(stages.map(stage => [stage[0].match(/\sAS\s+(\S+)$/i)?.[1], stage]));
  assert.ok(!builds.has(runtime[0].split(/\s+/)[1]), "Runtime stage must not extend a build stage");

  const copies = runtime.filter(line => /^(COPY|ADD)\s/i.test(line));
  const source = copies[0]?.match(/^COPY\s+--from=(\S+)\s+\/build\/pulse\.mjs\s+\S+$/i)?.[1];
  assert.ok(copies.length === 1 && builds.has(source), "Runtime stage must copy only the bundled pulse.mjs");

  const bundle = builds.get(source).find(line => /^RUN\s.*\besbuild\b/i.test(line))?.split(/\s+/) ?? [];
  for (const flag of ["--bundle", "--minify", "--loader:.wasm=binary", "--conditions=pulse-bundle", "--outfile=pulse.mjs"])
    assert.ok(bundle.includes(flag), `Dockerfile esbuild command must use ${flag}`);
  assert.ok(!bundle.some(flag => flag.startsWith("--sourcemap")), "Dockerfile must not generate source maps");
}

function verifyWranglerConfig() {
  const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync("wrangler.jsonc", "utf8"));
  assert.ok(!error, "Invalid wrangler.jsonc");
  assert.equal(config.minify, true, "wrangler.jsonc must set minify to true");
  assert.equal(config.keep_names, false, "wrangler.jsonc must set keep_names to false, or functions copied into the page fail in the browser");
  assert.equal(config.upload_source_maps, false, "wrangler.jsonc must set upload_source_maps to false");
}

function verifyWorkerBundle() {
  const outdir = mkdtempSync(join(tmpdir(), "pulse-worker-"));
  try {
    execFileSync("npx", ["--yes", "wrangler@4", "deploy", "--dry-run", "--minify", "--outdir", outdir], {
      stdio: "inherit",
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    });
    const files = readdirSync(outdir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name));
    assert.ok(files.some(file => /\.m?js$/.test(file)), "Worker output is missing the bundled JavaScript");
    const wasm = files.filter(file => file.endsWith(".wasm"));
    assert.equal(wasm.length, 1, "Worker must include the Blasto module");
    assert.deepEqual(readFileSync(wasm[0]), readFileSync("generated/blasto/program.wasm"));
    for (const file of files) {
      assert.doesNotMatch(file, /\.([cm]?ts|tsx|blasto|map)$/i, `Worker output contains ${file}`);
      assert.ok(!readFileSync(file, "utf8").includes("sourceMappingURL"), `${file} references a source map`);
    }
  } finally {
    rmSync(outdir, { recursive: true, force: true });
  }
}

verifyDockerfile();
verifyWranglerConfig();
verifyWorkerBundle();
console.log("Verified compiled-only distribution");
