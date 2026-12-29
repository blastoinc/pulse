import { ask, discovery, object, str } from "./blasto-runtime.ts";
import { DurableObject } from "cloudflare:workers";
import { EmailMessage } from "cloudflare:email";
import { cloudflare } from "./adapters/cloudflare.ts";
import { d1 } from "./adapters/d1.ts";
import { r2 } from "./adapters/object-storage.ts";
import { remote, StorageFailure, type RemoteStorage } from "./adapters/database.ts";
import { hosted, runtime } from "./runtime.ts";
import type { Env } from "./types.ts";

// The Durable Object stays the single writer for every database choice.
export class PulseDO extends DurableObject<Env> {
  private handle = this.start();
  private start() {
    let backend = this.env.STORAGE_BACKEND || "cloudflare";
    // Wrangler can load a shared .env. These Node values have never applied to Workers.
    if (backend === "sqlite" || backend === "postgres") backend = "cloudflare";
    const config: Partial<Env> = {
      ...this.env,
      STORAGE_BACKEND: backend,
      objects: this.env.R2_BUCKET && r2(this.env.R2_BUCKET),
      MAIL: this.env.EMAIL && (async mail => {
        const { from, raw } = ask("client.mail", mail, object({ from: str, raw: str }));
        await this.env.EMAIL!.send(new EmailMessage(from, mail.to, raw));
      }),
    };
    return backend === "cloudflare"
      ? runtime(cloudflare(this.ctx.storage), config)
      : hosted(() => this.open(backend), config);
  }
  private async open(backend: string) {
    if (backend === "hyperdrive") return this.openHyperdrive();
    if (backend !== "d1") throw new StorageFailure("Unsupported STORAGE_BACKEND");
    if (!this.env.DB) throw new StorageFailure("STORAGE_BACKEND=d1 needs the DB binding");
    return remote(d1(this.env.DB));
  }
  // src/hyperdrive.ts overrides this, which keeps the MySQL driver out of the default bundle.
  protected async openHyperdrive(): Promise<RemoteStorage> {
    throw new StorageFailure("STORAGE_BACKEND=hyperdrive needs main set to src/hyperdrive.ts");
  }
  fetch(request: Request) {
    return this.handle(request);
  }
}
export default {
  fetch(request, env) {
    return env.PULSE.get(env.PULSE.idFromName(discovery.service)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
