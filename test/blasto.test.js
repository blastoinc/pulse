import test from "node:test";
import assert from "node:assert/strict";
import { discovery, invoke } from "../src/blasto-runtime.ts";
import { score } from "../src/research.ts";

test("the WASI program preserves the durable writer and API identifiers", () => {
  assert.deepEqual(discovery, {
    ok: true, service: "blasto-pulse", api_version: "1",
    capabilities: ["versioned_migrations", "crash_recovery_rollback"],
  });
  assert.equal(invoke("route", "/api/v1/waitlist"), "waitlist");
  assert.deepEqual(JSON.parse(invoke("switcher")),
    ["command-center", "core", "vibe", "pulse", "bots", "admin"]);
  assert.equal(invoke("sibling", "pulse.dev.blasto.dev"), ".dev.blasto.dev");
  assert.equal(invoke("sibling", "pulse.blasto.dev"), ".blasto.dev");
  assert.equal(invoke("sibling", "localhost"), ".blasto.dev");
  assert.equal(invoke("sibling", "pulse.example.org"), ".blasto.dev");
  assert.equal(invoke("sibling", "evilblasto.dev"), "");
  for (const suffix of ["/", "%00", "-other"])
    assert.notEqual(invoke("route", "/api/v1/waitlist" + suffix), "waitlist");
  assert.throws(() => invoke("route", "/api/waitlist\0"), /Invalid WASI/);
  assert.equal(invoke("artifact", "á".repeat(8000) + "clínica"), "referral records");
});

test("fractional signals and ordered score ties retain API v1 rounding", () => {
  const keys = ["pain_severity", "frequency", "willingness_to_pay", "market_gap", "build_feasibility"];
  for (const values of [
    [0, 0, 0, 0, 10], [0, 0, 0, 0, 9.999999], [0.25, 50.9, 42.01, 100, 1e-7],
    [100, 100, 100, 100, 100], [0, 0, 0, 0, 0],
  ]) {
    const [a, b, c, d, e] = values;
    const data = Object.fromEntries(keys.map((key, i) => [key, values[i]]));
    assert.equal(score(data).pulse_score, Math.round((30*a + 20*b + 20*c + 15*d + 15*e) / 100));
  }
  const scores = Array.from({ length: 101 }, (_, i) => i);
  assert.deepEqual(JSON.parse(invoke("rank", JSON.stringify(scores))), scores.reverse());
});
