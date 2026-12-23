import { local, publicOrigin } from "./local.ts";
import {
  acceptBearer,
  coreOrigin,
  passwordLogin,
  revokeAndLogout,
  setCookie,
  validateSession,
} from "./core-sso.ts";
import {
  digest,
  Failure,
  hex,
  id,
  required,
  type User,
  type Workspace,
  type Session,
  type Body,
} from "./types.ts";
import { translate } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import type { Client } from "./core_client.ts";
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
export function address(input: unknown) {
  const email = required(input).toLowerCase();
  if (
    !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) ||
    email.length > 254
  )
    throw new Failure(400, "Invalid email");
  return email;
}
export function profile({
  id,
  email,
  role,
  workspace_id,
  preferred_language,
}: User) {
  return { id, email, role, workspace_id, preferred_language };
}
export class Auth {
  db: SyncKvStorage;
  client: Client;
  constructor(db: SyncKvStorage, client: Client) {
    this.db = db;
    this.client = client;
  }
  static token(req: Request) {
    return (
      req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1] ??
      req.headers.get("cookie")?.match(/(?:^|;\s*)pulse=([^;]+)/)?.[1]
    );
  }
  static async key(req: Request) {
    const token = this.token(req);
    return token ? "session:" + (await digest(token)) : "";
  }
  static async lookup(db: SyncKvStorage, req: Request, cleanup = false) {
    const key = await this.key(req);
    const s = key && db.get<Session>(key);
    if (s && s.expires > Date.now()) {
      const u = db.get<User>("user:" + s.email);
      if (u?.revision === s.revision) return u;
    }
    if (cleanup && s) db.delete(key);
  }
  async current(req: Request) {
    const env = this.client.env,
      key = await Auth.key(req);
    if (coreOrigin(env)) {
      if (!key) return;
      const valid = this.db.get(key)
        ? await validateSession(this.db, key, env)
        : await acceptBearer(this.db, key, Auth.token(req)!, env);
      if (!valid) return;
    } else if (key && this.db.get<Session>(key)?.core_sid) {
      // Without Core there is no way to check this session.
      this.db.delete(key);
    }
    return Auth.lookup(this.db, req, true);
  }
  async action(action: string, b: Body, req: Request, lang: Language) {
    const env = this.client.env;
    if (coreOrigin(env)) {
      if (action === "logout") {
        const key = await Auth.key(req);
        // Resolve an unseen Core access token to the session it belongs to.
        if (key && !this.db.get(key)) await this.current(req).catch(() => undefined);
        const { ok, logout_url } = await revokeAndLogout(this.db, key, env, publicOrigin(req));
        return { cookie: setCookie(req, env, "pulse", "", 0), ok, logout_url };
      }
      if (action !== "login") throw new Failure(403, "ssoManaged");
      const { token, user } = await passwordLogin(this.db, env, b);
      return {
        cookie: setCookie(req, env, "pulse", token, 86400),
        ok: true,
        user: profile(user),
        token,
      };
    }
    const secure = local(req, env) && req.url.startsWith("http:") ? "" : "; Secure";
    const cookie = (token: string, age: number) =>
      "pulse=" +
      token +
      "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
      age +
      secure;
    if (action === "logout") {
      const k = await Auth.key(req);
      if (k) this.db.delete(k);
      return { cookie: cookie("", 0), ok: true };
    }
    if (action === "reset-password") {
      const k = "reset:" + (await digest(required(b.token)));
      const salt = id();
      const hash = await derive(password(b), salt);
      const s = this.db.get<Session>(k);
      const user = s && this.db.get<User>("user:" + s.email);
      if (
        !s ||
        !user ||
        s.expires <= Date.now() ||
        s.revision !== user.revision
      )
        throw new Failure(400, "Invalid or expired link");
      this.db.delete(k);
      this.db.put("user:" + user.email, {
        ...user,
        salt,
        hash,
        revision: user.revision + 1,
      });
      return { ok: true };
    }
    const email = address(b.email),
      k = "user:" + email;
    let user = this.db.get<User>(k);
    if (action === "forgot-password") {
      if (user) {
        const token = id() + id();
        this.db.put<Session>("reset:" + (await digest(token)), {
          email,
          expires: Date.now() + 1800000,
          revision: user.revision,
        });
        await this.client
          .mail({
            to: email,
            subject: translate(user.preferred_language ?? lang, "resetSubject"),
            text: translate(user.preferred_language ?? lang, "resetBody", {
              url: "https://pulse.blasto.dev/#reset=" + token,
            }),
          })
          .catch(() => console.error("Password email failed"));
      }
      return { ok: true };
    }
    const pass = password(b);
    const token = id() + id(),
      session = "session:" + (await digest(token));
    if (action === "login") {
      const hash = await derive(pass, user?.salt ?? id());
      if (
        !user ||
        hash !== user.hash ||
        this.db.get<User>(k)?.revision !== user.revision
      )
        throw new Failure(401, "Invalid credentials");
    } else {
      const salt = id(),
        hash = await derive(pass, salt);
      const owner = action === "setup";
      const checkAvailable = () => {
        if (owner === !!this.db.get("owner") || this.db.get(k))
          throw new Failure(409, "Account unavailable or setup state changed");
      };
      checkAvailable();
      await this.client.redeem(b.invite_code ?? b.inviteCode, email);
      checkAvailable();
      user = {
        id: id(),
        email,
        salt,
        hash,
        revision: 0,
        workspace_id: id(),
        role: owner ? "owner" : "member",
      };
      this.db.put(k, user);
      if (owner) this.db.put("owner", user.id);
      this.db.put<Workspace>("workspace:" + user.workspace_id, {
        id: user.workspace_id,
        owner_id: user.id,
        created_at: Date.now(),
      });
    }
    this.db.put<Session>(session, {
      email,
      expires: Date.now() + 86400000,
      revision: user.revision,
    });
    return { cookie: cookie(token, 86400), user: profile(user), token };
  }
}
function password(b: Body) {
  if (
    typeof b.password !== "string" ||
    b.password.length < 8 ||
    b.password.length > 512
  )
    throw new Failure(400, "Use 8-512 password characters");
  return b.password;
}
