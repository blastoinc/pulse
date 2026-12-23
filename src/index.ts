import { DurableObject } from "cloudflare:workers";
import { EmailMessage } from "cloudflare:email";
import { cloudflare, r2 } from "./adapters/cloudflare.ts";
import { runtime } from "./runtime.ts";
import type { Env } from "./types.ts";

export class PulseDO extends DurableObject<Env> {
  private handle = runtime(cloudflare(this.ctx.storage), {
    ...this.env,
    objects: this.env.R2_BUCKET && r2(this.env.R2_BUCKET),
    MAIL: this.env.EMAIL && (async (from, to, raw) => {
      await this.env.EMAIL!.send(new EmailMessage(from, to, raw));
    }),
  });
  fetch(request: Request) {
    return this.handle(request);
  }
}
export default {
  fetch(request, env) {
    return env.PULSE.get(env.PULSE.idFromName("blasto-pulse")).fetch(request);
  },
} satisfies ExportedHandler<Env>;
