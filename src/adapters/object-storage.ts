import { call, either, object, oneOf, str, type Shape } from "../blasto-runtime.ts";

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

const encoded = (body: Uint8Array) => {
  let binary = "";
  // A call takes a limited number of arguments.
  for (let i = 0; i < body.length; i += 0x8000) binary += String.fromCharCode(...body.subarray(i, i + 0x8000));
  return btoa(binary);
};
// A file in R2 travels to and from a rule as base64 text, so its size is limited.
const largest = 3 * 1024 * 1024 - 64;

/** Asks blasto/files.blasto about one file. Access holds the binding or the sign-in. */
const files = (where: { r2?: true; bucket?: string }, access: object) =>
  async <T>(op: string, facts: object, shape: Shape<T>, file?: string): Promise<T> => {
    const answer = await call(op, { ...where, ...facts }, either(shape, object({ error: str })), access, file);
    if (typeof answer === "object" && answer !== null && "error" in answer) throw Error("Object storage: " + answer.error);
    return answer as T;
  };

export function r2(binding: R2Bucket): Objects {
  const go = files({ r2: true }, { R2_BUCKET: binding });
  return {
    async get(key) {
      const found = await go("files.get", { key }, either(oneOf("missing", "empty"), object({ file: str })));
      if (found === "empty") return new Uint8Array();
      if (found !== "missing") return Uint8Array.from(atob(found.file), c => c.charCodeAt(0));
    },
    async put(key, body) {
      if (body.length > largest) throw Error("Object storage: the file is too large");
      await go("files.put", { key }, oneOf("saved"), encoded(body));
    },
    async delete(key) { await go("files.delete", { key }, oneOf("gone")); },
  };
}

export function s3(env: Record<string, string | undefined>): Objects {
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION = "us-east-1" } = env;
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY || !S3_SECRET_KEY) throw Error("S3 config");
  const go = files({ bucket: S3_BUCKET }, {
    S3_ENDPOINT_URL: new URL(S3_ENDPOINT).origin, AWS_REGION: S3_REGION,
    AWS_ACCESS_KEY_ID: S3_ACCESS_KEY, AWS_SECRET_ACCESS_KEY: S3_SECRET_KEY,
  });
  // The rule signs a link, so a file of any size goes straight to the server.
  const send = async (key: string, body?: Uint8Array): Promise<Uint8Array | undefined> => {
    const { link } = await go("files.link", { key, save: body !== undefined }, object({ link: str }));
    let status: number, data: Uint8Array;
    // A stalled server cannot hold a transfer open. Each part gets 60 seconds and 1 more for every 100 KB.
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const allow = (bytes: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => stop.abort(), Math.min(60_000 + bytes / 100, 2 ** 31 - 1));
    };
    try {
      allow(body?.length ?? 0);
      const response = await fetch(link, { method: body ? "PUT" : "GET", body: body?.slice(), redirect: "manual", signal: stop.signal });
      allow(Number(response.headers.get("Content-Length")) || 0);
      status = response.status;
      data = new Uint8Array(await response.arrayBuffer());
    } catch {
      // The original error can hold the link, which works like a password.
      throw Error("Object storage: the transfer failed");
    } finally {
      if (timer) clearTimeout(timer);
    }
    const reply = status === 200 ? "" : new TextDecoder().decode(data.subarray(0, 4096));
    if (await go("files.reply", { status, reply }, oneOf("done", "missing")) === "done") return data;
    if (body) throw Error("Object storage: the file was not saved");
  };
  return {
    get: key => send(key),
    async put(key, body) { await send(key, body); },
    async delete(key) { await go("files.delete", { key }, oneOf("gone")); },
  };
}
