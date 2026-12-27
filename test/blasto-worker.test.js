import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { register } from "node:module";
import test from "node:test";
import { KV } from "./adapter.js";

const { invoke } = await import("../src/blasto-runtime.ts");
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  try {
    if (["hn.algolia.com", "www.reddit.com", "api.github.com", "itunes.apple.com", "api.stackexchange.com", "www.federalregister.gov"].includes(new URL(String(url)).hostname))
      return new Response("{}", { status: 404 });
  } catch {}
  return nativeFetch(url, init);
};

test("compiled Pulse commands isolate argv, stdout and failures", () => {
  assert.equal(invoke("score", "[100,50,50,50,50]"), "65");
  assert.equal(invoke("score", "[0,2.5,0,0,0]"), "1");
  assert.equal(invoke("score", "[0,101,0,0,0]"), "-1");
  assert.equal(invoke("completion", "[]"), "0");
  assert.equal(invoke("completion", "[false,true,true]"), "67");
  assert.equal(invoke("artifact", "logística"), "delivery manifests");
  assert.equal(invoke("locale", "ES-MX"), "es");
  // Long language tags must not exceed the compiled list limit.
  assert.equal(invoke("locale", "en" + "-a".repeat(1100)), "en");
  assert.equal(invoke("locale", "es" + "-a".repeat(1100)), "es");
  assert.equal(invoke("locale", "fr" + "-a".repeat(1100)), "");
  assert.equal(invoke("hostname", "bad-.test"), "false");
  assert.throws(() => invoke("route", "/api/waitlist\0more"));
  assert.throws(() => invoke("score", "invalid"));
  assert.equal(invoke("route", "/api/waitlist/more"), "standard");
  assert.equal(invoke("rank", "[2,99,21]"), "[99,21,2]");
});

// Stub only the Cloudflare host classes. Use the actual Worker, DO, runtime
// authorization gate and synchronous storage adapter.
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier !== "cloudflare:workers" && specifier !== "cloudflare:email")
      return next(specifier, context);
    const source = "export class EmailMessage {} export class DurableObject { constructor(ctx,env){ this.ctx=ctx; this.env=env; } }";
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
  }
`));
const { default: worker, PulseDO } = await import("../src/index.ts");

function licensedEnv() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const payload = Buffer.from(JSON.stringify({
    license_id: "fixture", tenant_id: "test", access: "active", state: "active",
    issuedAt: new Date().toISOString(),
    nextCheckInAt: new Date(Date.now() + 60000).toISOString(),
    expires_at: null, offlineGraceHours: 0, entitlements: { products: ["pulse"] },
  })).toString("base64url");
  const signed = payload + "." + sign(null, Buffer.from(payload), privateKey).toString("base64url");
  return {
    BLASTO_INVITE_CODES: "TEST",
    BLASTO_LICENSE_KEY: "fixture",
    LICENSE_ED25519_PUBLIC_KEY: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    ADMIN: { fetch: async () => Response.json({ signed }) },
  };
}

test("Worker routes through the licensed single writer and ranks offline research", async () => {
  const env = licensedEnv();
  const storage = { kv: new KV(), transactionSync: work => work() };
  const writer = new PulseDO({ storage }, env);
  env.PULSE = {
    idFromName: name => name,
    get(name) {
      assert.equal(name, "blasto-pulse");
      return writer;
    },
  };
  let token;
  async function call(path, data, status = 200) {
    const response = await worker.fetch(new Request("https://pulse.test/api/" + path, {
      method: data ? "POST" : "GET",
      headers: token ? { Authorization: "Bearer " + token } : {},
      body: JSON.stringify(data),
    }), env);
    assert.equal(response.status, status, path);
    const result = await response.json();
    assert.equal(result.api_version, "1");
    return result;
  }
  const health = await call("health");
  assert.equal(health.recovery_status, "healthy");
  assert.equal(health.service, "blasto-pulse");
  const { capabilities } = await call("capabilities");
  assert.equal(capabilities.weighted_scoring, true);
  assert.equal(capabilities.lenses.length, 5);
  ({ token } = await call("auth/setup", {
    email: "test@example.org", password: "correct horse", invite_code: "TEST",
  }));
  const result = await call("research/runs", {
    industry: "Retail", persona: "Manager", workflow: "Returns",
  }, 201);
  assert.equal(result.run.source, "offline");
  const { opportunities } = await call("opportunities");
  assert.deepEqual(opportunities.map(o => o.score.pulse_score), [82, 81, 80, 79, 77]);
});
