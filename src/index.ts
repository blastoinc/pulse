import { DurableObject } from "cloudflare:workers";
import { PulseApp } from "./app.ts";
import type { Env } from "./types.ts";

export class PulseDO extends DurableObject<Env> {
  private app = new PulseApp(
    this.ctx.storage.kv,
    this.env,
    (work) => this.ctx.storage.transactionSync(work),
    (task) => this.ctx.waitUntil(task),
  );
  fetch(request: Request) {
    return this.app.fetch(request);
  }
}
export default {
  fetch(request, env) {
    return env.PULSE.get(env.PULSE.idFromName("blasto-pulse")).fetch(request);
  },
} satisfies ExportedHandler<Env>;
