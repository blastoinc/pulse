import { PulseApp } from "./app.ts";
import { License } from "./licensing.ts";
import type { Storage } from "./adapters/storage.ts";
import type { Env } from "./types.ts";

export function runtime(storage: Storage, config: Partial<Env>) {
  const license = new License(config, storage.db);
  let app: PulseApp | undefined;
  return async (request: Request) => {
    if (request.method === "GET" && new URL(request.url).pathname === "/healthz")
      return Response.json({ api_version: "1", ok: true });
    return license.serve(request, () => {
      app ??= new PulseApp(storage.db, {
        ...config,
        beforeResearchCommit: req => license.beforeCommit(req),
        licenseStatus: () => ({
          source: "admin", status: "active",
          expires_at: new Date(license.expiresAt).toISOString(),
        }),
      }, storage.transaction);
      return app.fetch(request);
    });
  };
}
