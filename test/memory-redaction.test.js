import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ask, str } from "../src/blasto-runtime.ts";

const mask = "[REDACTED]";
const scrub = (value, company = false) => ask("redaction.context", { value, company }, str);

test("WASI matches Core's context_redaction.json for personal and company entries", () => {
  const vectors = JSON.parse(readFileSync(new URL("./context_redaction.json", import.meta.url), "utf8"));
  for (const [kind, values] of Object.entries(vectors)) {
    for (const [index, value] of values.entries()) {
      for (const company of [true, false]) {
        const hidden = kind === "secret" || (kind === "personal" && company);
        assert.equal(scrub(value, company), hidden ? mask : value, kind + " " + index);
      }
    }
  }
});

test("redaction preserves surrounding text and handles repeated and incomplete credentials", () => {
  assert.equal(scrub("Keep this. OTP: 123456. Keep that."), "Keep this. [REDACTED]. Keep that.");
  assert.equal(scrub("Árbol 🍎 / client_secret='one two', 123-45-6789 / listo"), "Árbol 🍎 / [REDACTED], [REDACTED] / listo");
  assert.equal(scrub("private_key: -----BEGIN PRIVATE KEY-----\nsynthetic"), mask);
  assert.equal(scrub("Authorization: Bearer\tsynthetic"), mask);
  for (const token of ["xoxe-example123", "xoxc-example123", "xapp-example123", "AWS_SECRET_ACCESS_KEY=example", "pwd: example"])
    assert.equal(scrub(token), mask);
  assert.equal(scrub("gho_example123, xoxp-example123"), mask + ", " + mask);
  assert.equal(scrub("Bearer\u00a0synthetic"), mask);
  assert.equal(scrub("José@mañana.example", true), mask);
  assert.equal(scrub("a".repeat(3983) + " 4111111111111111"), "a".repeat(3983) + " " + mask);
  assert.equal(scrub("api_key: 4111 1111 1111 1111"), mask);
  assert.equal(scrub('OTP is "123456"'), mask);
  assert.equal(scrub("a.".repeat(1800) + "name@example.test", true), mask);
  assert.equal(scrub("a_".repeat(1900) + "token: sample"), mask);
});
