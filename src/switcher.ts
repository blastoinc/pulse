import {
  ask, bool, list, mapOf, maybe, nullable, num, object, oneOf, pack, str, urlFacts,
} from "./blasto-runtime.ts";
import type { Config, Session } from "./types.ts";
import icons from "./icons.json" with { type: "json" };

const appId = oneOf("command-center", "core", "vibe", "pulse", "bots", "admin");
const addresses = object({
  "command-center": maybe(str), core: maybe(str), vibe: maybe(str), pulse: maybe(str), bots: maybe(str), admin: maybe(str),
});

export function appIcon(path: string) {
  const { id, headers } = ask("switcher.icon", { path },
    object({ id: oneOf("", "command-center", "core", "vibe", "pulse", "bots", "admin"), headers: mapOf(str) }));
  return id ? new Response(icons[id], { headers }) : new Response(null, { status: 404 });
}

export function appSwitcher(env: Config, session: Session, sso: boolean) {
  const manifest = env.verifiedManifest?.();
  const { COMMAND_CENTER_URL, CORE_URL, CORE_SSO_URL, VIBE_URL, PULSE_URL, BOTS_URL, ADMIN_PUBLIC_URL } = env;
  const written = ask("switcher.addresses", {
    signed: pack(manifest?.instance_urls),
    env: pack({ COMMAND_CENTER_URL, CORE_URL, CORE_SSO_URL, VIBE_URL, PULSE_URL, BOTS_URL, ADMIN_PUBLIC_URL }),
  }, addresses);
  const urls = Object.fromEntries(Object.entries(written).map(([id, url]) =>
    [id, { ...urlFacts(url), ...pack({ written: url }) }]));
  return ask("switcher.view", {
    sso, licensed: !!manifest, manifest: pack(manifest), session: pack(session), urls: pack(urls), local: env.BLASTO_LOCAL_MODE,
  }, object({
    current_app: oneOf("pulse"), revision: num,
    entitled_apps: list(object({
      id: appId, name: str, icon_key: appId, web_url: str, uri_scheme: nullable(str), sso_handoff: bool,
    })),
  }));
}
