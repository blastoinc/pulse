export interface Objects {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, body: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
}

const encode = (s: string) => new TextEncoder().encode(s);
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b),
  n => n.toString(16).padStart(2, "0")).join("");
const digest = async (b: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", b.slice()));

export async function disk(root: string): Promise<Objects> {
  const fs = await import("node:fs/promises");
  await fs.mkdir(root, { recursive: true });
  const path = async (key: string) => root + "/" + await digest(encode(key));
  return {
    async get(key) {
      try { return await fs.readFile(await path(key)); }
      catch (e) { if ((e as { code?: string }).code !== "ENOENT") throw e; }
    },
    async put(key, body) { await fs.writeFile(await path(key), body); },
    async delete(key) { await fs.rm(await path(key), { force: true }); },
  };
}

async function mac(key: Uint8Array, value: string) {
  const k = await crypto.subtle.importKey("raw", key.slice(),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, encode(value)));
}

export function s3(env: Record<string, string | undefined>): Objects {
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION = "us-east-1" } = env;
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY || !S3_SECRET_KEY) throw Error("S3 config");
  const endpoint = new URL(S3_ENDPOINT);
  const request = async (method: string, key: string, body?: Uint8Array) => {
    const path = "/" + [S3_BUCKET, ...key.split("/")].map(part => {
      if (part === "." || part === "..") throw Error("Invalid key");
      return encodeURIComponent(part).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    }).join("/");
    const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const hash = await digest(body ?? new Uint8Array());
    const signed = "host;x-amz-content-sha256;x-amz-date";
    const canonical = [method, path, "", "host:" + endpoint.host,
      "x-amz-content-sha256:" + hash, "x-amz-date:" + date, "", signed, hash].join("\n");
    const scope = [date.slice(0, 8), S3_REGION, "s3", "aws4_request"];
    let secret = encode("AWS4" + S3_SECRET_KEY);
    for (const part of scope) secret = await mac(secret, part);
    const signature = hex((await mac(secret, ["AWS4-HMAC-SHA256", date,
      scope.join("/"), await digest(encode(canonical))].join("\n"))).buffer);
    const res = await fetch(endpoint.origin + path, {
      method, body: body?.slice(), redirect: "error",
      headers: {
        "x-amz-date": date, "x-amz-content-sha256": hash,
        Authorization: `AWS4-HMAC-SHA256 Credential=${S3_ACCESS_KEY}/${scope.join("/")}, SignedHeaders=${signed}, Signature=${signature}`,
      },
    });
    if (method === "GET" && res.status === 404) return;
    if (!res.ok) throw Error("S3 " + res.status);
    return res;
  };
  return {
    async get(key) {
      const res = await request("GET", key);
      if (res) return new Uint8Array(await res.arrayBuffer());
    },
    async put(key, body) { await request("PUT", key, body); },
    async delete(key) { await request("DELETE", key); },
  };
}
