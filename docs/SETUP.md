# Setting up Blasto Pulse

## Install with the Blasto Stack Installer

This is the intended path for everyone who is not a developer or system operator. The separate [Blasto Stack Installer](https://github.com/blastoinc/stack-installer) handles the technical setup in GUI or CLI mode. At most, you need to know your domain. You should not need to paste keys, edit files or run the commands on this page.

| You decide | Recommended |
| --- | --- |
| Domain | The address where people will open Pulse |

The installer chooses Hyperdrive with MySQL.

Blasto Node is a separate product that installs compute and the AI worker. Pulse does not need it to start. Without a Blasto Core connection, research runs offline.

After installation, open Pulse and create the owner account with the setup code of your installation.

Blasto Pulse is free. To run its Docker image on your own server, see [self-hosting](self-hosting.md).

## Manual setup

The rest of this page is a reference for operators and Blasto developers. The `npm` and `npx wrangler` commands run from this repository and are for Blasto developers. Everyone else can use the installer or the Docker image above.

### Local development

Use a current Node 22 release. Run `npm ci`, copy `.dev.vars.example` to `.dev.vars` and run `npm run dev`. The example turns on local mode, which needs no setup code on your own computer. Wrangler maintains local state under `.wrangler`. Local and deployed accounts are separate.

### The first owner

The first successful setup creates the owner. Make up a long random code, for example with `openssl rand -hex 24`, and save it as `BLASTO_SETUP_CODE` before you open Pulse to others. On Workers use `npx wrangler secret put BLASTO_SETUP_CODE`. Elsewhere put it in `.env`. Pulse asks for this code once. After that you can remove it.

| Answer from `POST /api/auth/setup` | Meaning |
| --- | --- |
| 503 `SETUP_CODE_NOT_CONFIGURED` | The installation has no `BLASTO_SETUP_CODE` yet. |
| 403 `SETUP_CODE_INVALID` | The code is missing or wrong. |
| 429 `RATE_LIMITED` | There were 10 wrong codes in one minute. Wait for the seconds in `Retry-After`. |

Send the code as `setup_code`. `invite_code` and `inviteCode` work too, for older apps. Only `BLASTO_LOCAL_MODE=true` on localhost, 127.0.0.1 or ::1 works without a code.

### More accounts

Registration is closed, and `POST /api/auth/register` returns 403 `REGISTRATION_CLOSED`. To open it, set `BLASTO_INVITE_CODES` to codes that you make up, separated by commas. Upper and lower case do not matter. Each code works until you remove it. Pulse checks codes itself and asks no other service. Each new account has its own private data.

Email ownership remains unverified. The limit on wrong codes is kept in memory and counts all visitors together, so also rate-limit auth routes at the edge. Confirm the identity of each recipient before sharing.

## Database

When deploying from this repository, run `npm run setup` before the first deployment. It asks for a database and updates `wrangler.jsonc`, or `.env` for a self-hosted server. Hyperdrive with MySQL is recommended because it is more reliable than D1. D1 is supported and fine for many cases.

| Key | Hyperdrive with MySQL (recommended) | D1 |
| --- | --- | --- |
| `vars.STORAGE_BACKEND` | `hyperdrive` | `d1` |
| Binding | `HYPERDRIVE` in `hyperdrive`, with `id` | `DB` in `d1_databases`, with `database_name` and `database_id` |
| `main` | `src/hyperdrive.ts` | `src/index.ts` |
| `compatibility_flags` | `nodejs_compat` | None |

Create the resource first, then pass its ID to setup:

```sh
npx wrangler hyperdrive create blasto-pulse --caching-disabled \
  --connection-string="mysql://USER:PASSWORD@HOST:3306/DATABASE"
npm run setup -- --database hyperdrive --id HYPERDRIVE_ID

npx wrangler d1 create blasto-pulse
npm run setup -- --database d1 --id DATABASE_ID
```

Keep Hyperdrive caching disabled. Cached reads can return old sessions and permissions. Use a dedicated MySQL database and a user with CREATE, SELECT, INSERT, UPDATE and DELETE. Pulse creates the `pulse_meta` and `pulse_kv` tables on first use, and `pulse_stage` for its first large save. For local development with Hyperdrive, set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` to a `mysql://` URL before `npm run dev`.

Self-hosted servers cannot use Hyperdrive or D1 bindings. Set `STORAGE_BACKEND=mysql` and `DATABASE_URL` in `.env` to use a direct MySQL connection. See [self-hosting](self-hosting.md#persistence-and-mail).

An unset `STORAGE_BACKEND` (or `cloudflare`) keeps data in PulseDO storage, so existing Workers need no changes. Switching databases does not move data. An empty database opens owner setup again, so keep `BLASTO_SETUP_CODE` set while you switch.

PulseDO remains the single writer. It loads the dataset into memory, applies each request and stores changed keys in one transaction before responding. Keep the dataset well below the 128 MB Worker memory limit. If another writer changed the data, the request returns 409 `STORAGE_CONFLICT` and the next request reloads. An unreachable or misconfigured database returns 503 `STORAGE_UNAVAILABLE`.

## Deploy

Set the `BLASTO_SETUP_CODE` secret before the first visit. See [the first owner](#the-first-owner).

1. Authenticate Wrangler with the intended Cloudflare account. Set the service origins as Worker variables and add credentials with `npx wrangler secret put CORE_API_TOKEN`, repeating for VIBE_API_TOKEN as needed. Set `PULSE_URL` to the address of Pulse. Use HTTPS origins without paths. Local development also accepts HTTP on localhost.
2. For email, enable the commented EMAIL binding in wrangler.jsonc, configure the sending domain, set EMAIL_FROM and verify delivery to intended recipients. The optional R2_BUCKET is reserved for future attachments.
3. Run `npm run deploy` to apply migration v1 and deploy. Assign your domain as the Worker custom domain.
4. Check `GET /api/health`, finish setup, and review Settings. Run a sample research request and import to verify connectivity.

## System Context

Pulse keeps personal memory under the signed-in account and company memory under the installation. Personal learning starts enabled. Company learning starts disabled. An owner can enable company suggestions and approve them through the [System Context API](../spec/service.blastospec). Use `GET /api/context/system?scope=all` to see both tiers. The context API uses version `2026-12-22`.

Open **Settings → Memory** to add, edit, forget or clear memories. **Import** accepts pasted text, ChatGPT and Claude exports, Cursor rules, Blasto JSON and text or Markdown files. Review the checked items before saving. Previews expire after 30 minutes. Only an owner can choose Company as the destination. Open **Advanced** to restore forgotten entries, export memory, configure sync or review company suggestions.

For research and Vibe handoffs, Pulse sends memory only to the service origins that the deployment sets in `CORE_URL` and `VIBE_URL`. Nobody can redirect a teammate's memory from Settings.

To connect the Core hub, an owner sets `peers.core_url` and `peer_tokens.core_token` through `PUT /api/context/system/settings`. Configure Core's Pulse peer credential to match. Use trusted HTTPS origins. Pulse sends changes and scoped clears to configured peers. A signed-in user can exchange snapshots with `POST /api/context/system/sync` and an empty JSON object. Check `peer_status` for failed delivery and `unsupported_scopes` for older peers. An empty token string removes the saved credential. Changing an existing peer origin invalidates its credential.

With shared sign-in, personal sync uses the Core subject. For local accounts it uses the Pulse user ID. If Core issued a service token for sync, store it as the optional deployment secret `CORE_CONTEXT_SERVICE_TOKEN`. It takes precedence for outgoing requests only when the configured Core peer origin matches `CORE_SSO_URL`. Keep peer credentials separate from browser sessions, research credentials and the SSO client secret.

## Optional Cloudflare Turnstile

Leave `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` unset to keep browser forms working without a bot check. Set both to protect `#auth` login, register, setup and password reset. Store the secret with `npx wrangler secret put TURNSTILE_SECRET_KEY` on Workers, or in `.env` on a self-hosted server. Never commit the secret.

When both keys are set, Pulse loads the Turnstile widget, sends `cf-turnstile-response` with the form and verifies the token with Cloudflare before login, a new account or a password email. Partial configuration fails closed. Set `TURNSTILE_REQUIRED=true` to require Turnstile even if a key is missing. Native apps that use system-browser Core PKCE sign-in, the OIDC callback and bearer-authenticated API calls stay unchanged.

## Shared sign-in with Blasto Core

Set `CORE_SSO_URL` to let Blasto Core manage accounts, sign-in and permissions. Leave it unset to keep local accounts.

| Key | Value |
| --- | --- |
| `CORE_SSO_URL` | The public HTTPS origin of Core. It must equal the issuer in Core's `/.well-known/openid-configuration`. |
| `CORE_SSO_CLIENT_ID` | The client ID registered in Core. The default is `pulse`. |
| `CORE_SSO_CLIENT_SECRET` | The client secret. On Workers use `npx wrangler secret put CORE_SSO_CLIENT_SECRET`. |
| `CORE` | Optional service binding to the Core Worker for server requests. See the comment in `wrangler.jsonc`. |

Register Pulse with `POST /api/admin/sso/clients` in Core. Replace the origin with your own:

```json
{
  "client_id": "pulse",
  "app": "pulse",
  "name": "Blasto Pulse",
  "redirect_uris": ["https://pulse.example.com/api/auth/sso/callback"],
  "post_logout_redirect_uris": ["https://pulse.example.com/"],
  "backchannel_logout_uri": "https://pulse.example.com/api/auth/sso/backchannel-logout"
}
```

Give people a Pulse role in Core. An admin becomes an owner in Pulse and can use migrations and recovery across all workspaces. An analyst becomes a member. A viewer can read, ask Help and change their language, but nothing else. Permissions allowed or denied in Core apply as well.

The first sign-in links an existing Pulse account with the same email or creates one with its own workspace. Pulse trusts the email that Core sends, so check that the emails in Core belong to the right people before you turn this on. Existing local sessions end, and setup, registration and password reset return 403.

Pulse checks each session with Core at most every 15 seconds. Removed access stops working within that time. While Core is unreachable, authenticated requests return 503. Signing out revokes the Core session and opens the Core sign-out page, which ends the session in every app.

When someone opens Pulse with a live Pulse session, the app loads and the sign-in card stays hidden. When there is no Pulse session, Pulse asks Core with `prompt=none`. If Core already has a session, Pulse finishes sign-in and opens the app. If Core answers that nobody is signed in, Pulse shows the Sign in with Blasto Core card and waits 90 seconds before a new visit asks again. Only that answer starts the wait. A successful sign-in ends it.

Older mobile and desktop apps can keep using `POST /api/auth/login`. Core checks the password. When Core requires a second factor, include `mfa_code`. This grant is refused while Core allows only SSO. Clients can also send a Core access token as the bearer token if it was issued to a client whose app is `pulse`.

## Service adapters

These are the wire formats assumed by this repository. Confirm them against your deployed services before enabling production traffic.

| Service | Request | Response and fallback |
| --- | --- | --- |
| Blasto Core | POST CORE_URL/api/v1/ai/route with api_version, model, task pulse.research and input | Expects an opportunities array directly or under result. Each item needs title and problem, and may add kind (`feature` or `system`) and solution. Invalid or unreachable responses use general starter ideas. Pulse waits up to 100 seconds. Core needs an OpenAI or Anthropic key and a version with this endpoint. Usage counts against the installation owner in Core. |
| Blasto Vibe | POST VIBE_URL/api/projects/import with api_version, project and markdown. With VIBE_API_TOKEN it also sends X-Blasto-User-Id, X-Blasto-User-Email and, when set, X-Blasto-User-Name. The ID is the Core user ID for accounts linked by Core sign-in and the Pulse account ID otherwise | A successful HTTP response confirms import. When its url is on VIBE_URL, Pulse opens that page, where the person picks or creates a repository. A missing origin returns the bundle. A failed import returns 502 and names the HTTP status and reason from Vibe, or says that Vibe could not be reached. Check the destination before retrying. |

Pulse needs no license. For older apps, `GET /api/license/status` always returns the same answer with `mode` set to `free`, and looks nothing up. License and Admin settings that are still in your configuration are ignored, so you can delete them. `POST /api/v1/waitlist` and `POST /api/waitlist` return 410 `WAITLIST_CLOSED` and store nothing.

Service tokens use bearer authorization and stay bound to the configured origin. Workspace overrides receive no deployment token or user identity if the origin changes. Without `VIBE_URL`, `VIBE_API_TOKEN` only goes to `https://vibe.blasto.dev` and `https://vibe.dev.blasto.dev`. Only connect services trusted to handle project data. Research completion notifications are opt-in. Password resets always attempt delivery. Without EMAIL, notices are available only in the running client's in-memory outbox for development and tests. Reset links expire in 30 minutes. They point to `PULSE_URL`. Without it, Pulse sends no reset link and logs what to set, because the address in a request can be forged. Local mode on your own computer uses the local address.

## API examples

All JSON responses carry `api_version: "1"`, including errors. Send JSON bodies. Browser sessions use the HttpOnly pulse cookie. Mobile clients can send the token from setup, register or login in the Authorization header. Sessions expire after 24 hours. Resetting the password invalidates existing sessions.

```sh
base=http://localhost:8787/api
curl "$base/capabilities"
curl "$base/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"research@example.org","password":"example only"}'
# Set TOKEN to the returned session token.
curl "$base/research/runs" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"industry":"Logistics","persona":"Dispatcher","workflow":"Matching deliveries","lenses":["workflow_bottlenecks"],"selections":{"buyer":["Team lead"]},"notes":{"buyer":"Ask about weekend staffing"}}'
curl "$base/opportunities?min_score=70&tag=workflow_bottlenecks" -H "Authorization: Bearer $TOKEN"
```

Use an opportunity ID as the project ID. POST an email and role (viewer or editor) to its shares endpoint. Reposting changes that role. Viewers can read the opportunity and export associated worksheets. Editors can also update the opportunity, run its stress test and edit worksheets. The owner controls deletion, sharing and import. Run history remains private.

Create a worksheet with `{"opportunity_id":"…"}`. PATCH it with `{"selections":{"buyer":["Founder"]},"notes":{"scope":"Pilot with one site"}}`. Use section IDs from the response. Unmentioned decisions are preserved. The export route returns text/markdown.

## Help & Docs

The reader serves this release's bundled English and Spanish articles without a website request. Open `#help/docs` or `#help/assistant` after signing in. Desktop menus can also use `?help=docs` and `?help=assistant`.

For AI answers, configure your provider and model in Blasto Core. Pulse uses CORE_URL for research and CORE_SSO_URL for Help. Sign in with Blasto Core so Help can send the session to the issuing Core.

Help sends the recent conversation and matching articles to POST /api/help/ask at that origin. Blasto Core must use the signed-in account's AI configuration, answer only from the supplied documentation and return answer, ai_configured, provider and model. Pulse builds citations locally. Without a usable SSO session, Pulse returns localized excerpts. Chat history stays in tab session storage per account and language and clears on sign-out.

## Trust and Guardrails

Settings links to Blasto Core for approvals and emergency stop. Trust API calls use the signed-in Core session. Core enforces tenant, role and MFA checks. Sharing a project gives no fleet access. Deployment research credentials stay separate.

A failed research request, failed Vibe import or unexpected application error can signal an error. Malformed research results and watchdog crashes signal an invariant. Reports are best effort. Core decides when to trip a breaker and pause the bot.
