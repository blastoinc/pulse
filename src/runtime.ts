import { PulseApp } from "./app.ts";
import { ask, copy, errorStatus, mapOf, object, oneOf } from "./blasto-runtime.ts";
import { refuse } from "./failure.ts";
import { License } from "./licensing.ts";
import { failure, StorageConflict, StorageFailure, type RemoteStorage } from "./adapters/database.ts";
import type { Storage } from "./adapters/storage.ts";
import { render } from "./i18n/catalog.ts";
import { DEFAULT_LANGUAGE, languageFromAcceptLanguage } from "./i18n/languages.ts";
import type { Env } from "./types.ts";

function liveness(request: Request) {
  try {
    if (ask("route.live", { method: request.method, path: new URL(request.url).pathname }, oneOf("live", "app")) === "live")
      return Response.json({ api_version: "1", ok: true });
  } catch {
    return refuse();
  }
}

export function runtime(storage: Pick<Storage, "db" | "transaction">, config: Partial<Env>) {
  const license = new License(config, storage.db);
  let app: PulseApp | undefined;
  return async (request: Request) => {
    const live = liveness(request);
    if (live) return live;
    return license.serve(request, () => {
      app ??= new PulseApp(storage.db, {
        ...config,
        beforeResearchCommit: req => license.beforeCommit(req),
        verifiedManifest: () => license.manifest,
        licenseStatus: () => ({
          source: "admin", status: license.status,
          expires_at: license.expiresAt,
        }),
      }, storage.transaction);
      return app.fetch(request);
    });
  };
}

/** Serve from a network database. A response is only returned once its changes are stored. */
export function hosted(open: () => Promise<RemoteStorage>, config: Partial<Env>) {
  async function start() {
    const storage = await open();
    return { storage, handle: runtime(storage, config) };
  }
  let session: ReturnType<typeof start> | undefined;
  return async (request: Request) => {
    const live = liveness(request);
    if (live) return live;
    const current = session ??= start().catch(error => { throw failure(error); });
    try {
      const { storage, handle } = await current;
      try { return await handle(request); }
      finally { await storage.flush(); }
    } catch (error) {
      if (!(error instanceof StorageFailure)) throw error;
      // Reload from the database before serving again.
      if (session === current) session = undefined;
      const conflict = error instanceof StorageConflict;
      const cause = error.cause as { code?: string; message?: string } | undefined;
      console.error("Pulse storage failure", error.message, cause?.code ?? cause?.message ?? "");
      try {
        const lang = languageFromAcceptLanguage(request.headers.get("Accept-Language")) ?? DEFAULT_LANGUAGE;
        const { status, body } = ask("route.storage", { conflict }, object({ status: errorStatus, body: mapOf(copy) }));
        return Response.json(
          Object.fromEntries(Object.entries(body).map(([key, item]) => [key, render(lang, item)])),
          { status, headers: { "Cache-Control": "no-store" } });
      } catch {
        return refuse();
      }
    }
  };
}
