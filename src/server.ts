import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import process from "node:process";
import { connect } from "../generated/blasto/node.mjs";
import { useConnect } from "../generated/blasto/host.mjs";
import { ask, num } from "./blasto-runtime.ts";
import { RulesFailure } from "./failure.ts";
import { remote } from "./adapters/database.ts";
import { smtp } from "./adapters/email.ts";
import { mysql, mysqlUrl } from "./adapters/mysql.ts";
import { disk, s3 } from "./adapters/object-storage.ts";
import { postgres, PostgresConflict, sqlite } from "./adapters/storage.ts";
import { hosted, runtime } from "./runtime.ts";

// Blasto rules open their database connections through Node.
useConnect(connect);

async function start() {
  const { env } = process;
  const backend = env.STORAGE_BACKEND || "sqlite";
  const objectBackend = env.OBJECT_STORAGE_BACKEND || "local";
  if (!["mysql", "postgres", "sqlite"].includes(backend) || !["local", "s3"].includes(objectBackend))
    throw Error("Invalid Node backend");
  const config = {
    ...env,
    STORAGE_BACKEND: backend,
    objects: objectBackend === "s3" ? s3(env) : await disk(env.OBJECT_STORAGE_PATH || "objects"),
    MAIL: env.SMTP_HOST ? smtp(env) : undefined,
  };
  let serve: (request: Request) => Promise<Response>;
  let close = () => {};
  if (backend === "mysql") {
    const database = mysql(mysqlUrl(env.DATABASE_URL ?? ""));
    serve = hosted(() => remote(database), config);
  } else {
    const storage = backend === "postgres"
      ? await postgres(env.DATABASE_URL ?? "")
      : await sqlite(env.SQLITE_PATH || "pulse.sqlite");
    let handle = runtime(storage, config);
    // Serialize requests so a PostgreSQL flush is a complete request boundary.
    let pending = Promise.resolve();
    serve = request => {
      const run = pending.then(async () => {
        try { return await handle(request); }
        finally {
          try { storage.flush(); }
          catch (error) {
            if (!(error instanceof PostgresConflict)) process.exit(1);
            handle = runtime(storage, config);
            return new Response(null, { status: 409 });
          }
        }
      });
      pending = run.then(() => {}, () => {});
      return run;
    };
    close = storage.close;
  }

  const server = createServer(async (req, res) => {
    try {
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
      const host = headers.get("host") ?? "";
      if (!/^(?:[\w.-]+|\[[\da-f:]+\])(?::\d+)?$/i.test(host) || !req.url?.startsWith("/")) {
        res.writeHead(400);
        return res.end();
      }
      // Only large uploads need to check for a larger transport allowance.
      const defaultLimit = 16 * 1024 * 1024;
      let limit = defaultLimit;
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > limit && limit === defaultLimit)
          limit = ask("import.transport", { path: new URL(req.url, "http://" + host).pathname }, num);
        if (length > limit) {
          res.writeHead(413);
          return res.end();
        }
        chunks.push(chunk);
      }
      const scheme = headers.get("origin") === "https://" + host ? "https:" : "http:";
      const request = new Request(scheme + "//" + host + req.url, {
        method: req.method, headers, body: length ? Buffer.concat(chunks) : undefined,
      });
      const response = await serve(request);
      const body = new Uint8Array(await response.arrayBuffer());
      const cookies = response.headers.getSetCookie();
      res.writeHead(response.status, {
        ...Object.fromEntries(response.headers),
        // Object.fromEntries keeps only the last of several cookies.
        ...(cookies.length ? { "set-cookie": cookies } : {}),
      });
      res.end(body);
    } catch (error) {
      res.writeHead(error instanceof RulesFailure ? 503 : 500);
      res.end();
    }
  });
  server.listen(Number(env.PORT || 8080), env.HOST || "127.0.0.1");
  const shutdown = () => server.close(() => { close(); process.exit(0); });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

start().catch(() => {
  console.error("Pulse startup failed");
  process.exit(1);
});
