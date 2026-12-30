import { ask, bool, copy, either, maybe, num, object, oneOf, pack, str, urlFacts, yes } from "./blasto-runtime.ts";
import { homeOrigin, sessionCookie } from "./local.ts";
import {
  acceptBearer,
  coreOrigin,
  passwordLogin,
  revokeAndLogout,
  silentWait,
  validateSession,
} from "./core-sso.ts";
import {
  account as accountRecord,
  digest,
  hex,
  id,
  type User,
  type Workspace,
  type Session,
  type Body,
} from "./types.ts";
import { render } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import { refusal, refuse, type Client } from "./core_client.ts";
const encode = (s: string) => new TextEncoder().encode(s);
async function derive(password: string, salt: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return hex(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: encode(salt),
        iterations: 100000,
      },
      key,
      256,
    ),
  );
}
/** Report the length of a password to the rules, never the password. */
export const passwordSize = (b: Body) =>
  typeof b.password === "string" ? b.password.length : undefined;

export function address(input: unknown) {
  return ask("auth.address", { input }, str);
}
export const publicUser = object({
  id: str, email: str, role: oneOf("owner", "member", "viewer"), workspace_id: str,
  preferred_language: maybe(oneOf("en", "es")),
});
export function profile(user: User) {
  const { id, email, role, workspace_id, preferred_language } = user;
  return ask("auth.profile", { id, email, role, workspace_id, preferred_language }, publicUser);
}
const session = object({ email: str, expires: num, revision: num });
const start = either(
  object({ step: oneOf("sso.logout", "sso.login", "logout") }),
  either(object({ step: oneOf("reset"), token: str }), object({ step: oneOf("forgot", "login", "create"), email: str })),
);
const reset = either(object({ unset: yes }), object({ record: session, subject: copy, text: copy }));
/** Wrong codes in the current minute. They are kept in memory only, without addresses. */
interface Guesses { wrong: number; until: number }
const admitted = either(object({ done: yes }), object({ error: refusal, wrong: maybe(num), until: maybe(num) }));
// A Request never changes its credentials, so read and hash them once.
const keys = new WeakMap<Request, Promise<string>>();

export class Auth {
  db: SyncKvStorage;
  client: Client;
  private guesses: Record<string, Guesses> = {};
  constructor(db: SyncKvStorage, client: Client) {
    this.db = db;
    this.client = client;
  }
  static token(req: Request) {
    return ask("auth.credential", {
      authorization: req.headers.get("authorization"), cookie: req.headers.get("cookie"),
    }, str);
  }
  static async key(req: Request) {
    let key = keys.get(req);
    if (!key) {
      const token = this.token(req);
      key = token ? digest(token).then(hash => "session:" + hash) : Promise.resolve("");
      keys.set(req, key);
    }
    return key;
  }
  static async lookup(db: SyncKvStorage, req: Request, cleanup = false) {
    const key = await this.key(req);
    const s = key && db.get<Session>(key);
    if (!s) return;
    const u = db.get<User>("user:" + s.email);
    if (ask("auth.live", {
      now: Date.now(), session: pack(s), user: u && pack({ revision: u.revision }),
    }, bool)) return u;
    if (cleanup) db.delete(key);
  }
  async current(req: Request) {
    const env = this.client.env,
      key = await Auth.key(req),
      stored = key ? this.db.get<Session>(key) : undefined;
    const plan = ask("auth.current", {
      sso: !!coreOrigin(env), keyed: !!key, session: pack(stored),
    }, oneOf("none", "validate", "bearer", "drop", "lookup"));
    if (plan === "none") return;
    if (plan === "drop") this.db.delete(key);
    if (plan === "validate" && !await validateSession(this.db, key, env)) return;
    if (plan === "bearer" && !await acceptBearer(this.db, key, Auth.token(req), env)) return;
    return Auth.lookup(this.db, req, true);
  }
  /** Check the setup code or invite code of a new account, and count wrong guesses. */
  private admit(action: string, b: Body, req: Request) {
    const env = this.client.env;
    const answer = ask("auth.admit", {
      action, owned: !!this.db.get("owner"), local: env.BLASTO_LOCAL_MODE, url: urlFacts(req.url),
      setup_code: env.BLASTO_SETUP_CODE, invite_codes: env.BLASTO_INVITE_CODES,
      code: (action === "setup" && b.setup_code) || b.invite_code || b.inviteCode,
      now: Date.now(), ...this.guesses[action],
    }, admitted);
    if ("done" in answer) return;
    const { wrong, until } = answer;
    if (wrong !== undefined && until !== undefined) this.guesses[action] = { wrong, until };
    refuse(answer.error);
  }
  async action(action: string, b: Body, req: Request, lang: Language) {
    const env = this.client.env, db = this.db;
    const step = ask("auth.start", {
      action, sso: !!coreOrigin(env), password_size: passwordSize(b),
      b: pack({ email: b.email, token: b.token }),
    }, start);
    const password = b.password as string, email = "email" in step ? step.email : "", account = "user:" + email;
    switch (step.step) {
      case "sso.logout": {
        const key = await Auth.key(req);
        // Resolve an unseen Core access token to the session it belongs to.
        if (key && !db.get(key)) await this.current(req).catch(() => undefined);
        return { cookie: sessionCookie(req, env, "pulse", "", 0, true), ...await revokeAndLogout(db, key, env, req) };
      }
      case "sso.login": {
        const { token, user } = await passwordLogin(db, env, b);
        return {
          cookie: sessionCookie(req, env, "pulse", token, 86400, true),
          wait: silentWait(req, env, "signed_in"),
          ok: true,
          user: profile(user),
          token,
        };
      }
      case "logout": {
        const key = await Auth.key(req);
        if (key) db.delete(key);
        return { cookie: sessionCookie(req, env, "pulse", "", 0), ok: true };
      }
      case "reset": {
        const key = "reset:" + (await digest(step.token));
        const salt = id();
        const hash = await derive(password, salt);
        const s = db.get<Session>(key);
        const user = s && db.get<User>("user:" + s.email);
        const updated = ask("auth.reset", {
          now: Date.now(), session: pack(s), user: pack(user), salt, hash,
        }, accountRecord);
        db.delete(key);
        db.put("user:" + user!.email, updated);
        return { ok: true };
      }
      case "forgot": {
        const user = db.get<User>(account);
        if (user) {
          const token = id() + id();
          const letter = ask("auth.forgot", {
            email, token, now: Date.now(), revision: user.revision, origin: homeOrigin(req, env),
          }, reset);
          if ("unset" in letter) {
            console.error("Set PULSE_URL to the address of Pulse to send password reset links");
            return { ok: true };
          }
          const { record, subject, text } = letter;
          db.put<Session>("reset:" + (await digest(token)), record);
          const language = user.preferred_language ?? lang;
          await this.client
            .mail({ to: email, subject: render(language, subject), text: render(language, text) })
            .catch(() => console.error("Password email failed"));
        }
        return { ok: true };
      }
    }
    let user = db.get<User>(account);
    const token = id() + id(),
      key = "session:" + (await digest(token));
    if (step.step === "login") {
      const hash = await derive(password, user?.salt ?? id());
      // The account may have changed while the hash was derived.
      ask("auth.login", { hash, user: pack(user), current: db.get<User>(account)?.revision }, yes);
    } else {
      this.admit(action, b, req);
      const salt = id(),
        hash = await derive(password, salt);
      const checkAvailable = () => ask("auth.available", {
        action, owned: !!db.get("owner"), taken: !!db.get(account),
      }, yes);
      // Someone else may have set up Pulse while the hash was derived.
      // Everything from here to the last write is synchronous.
      checkAvailable();
      const created = ask("auth.account", {
        action, email, salt, hash, id: id(), workspace_id: id(), now: Date.now(),
      }, object({ owner: bool, user: accountRecord, workspace: object({ id: str, owner_id: str, created_at: num }) }));
      user = created.user;
      db.put(account, user);
      if (created.owner) db.put("owner", user.id);
      db.put<Workspace>("workspace:" + user.workspace_id, created.workspace);
    }
    db.put<Session>(key, ask("auth.session", { email, now: Date.now(), revision: user!.revision }, session));
    return { cookie: sessionCookie(req, env, "pulse", token, 86400), user: profile(user!), token };
  }
}
