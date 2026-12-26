# Self-hosting Blasto Pulse

This page is for operators who run Pulse on their own servers. If you are not technical, start with [installation](SETUP.md#install-with-the-blasto-stack-installer). The separate [Blasto Stack Installer](https://github.com/blastoinc/stack-installer) handles these steps in GUI or CLI mode. Blasto Node installs compute and the AI worker.

Obtain a commercial license key and trusted Ed25519 public key from Blasto Inc. Copy .env.example to .env, restrict permissions and fill in the licensing settings. Protect the configuration and system clock. Keep the signing key on Admin. Restrict access until the first owner completes setup.

## Launch

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. It screens research prompts, including those from scheduled runs.

* Run Pulse from the compiled Blasto packages. Use the [Blasto Stack Installer](https://github.com/blastoinc/stack-installer) or the licensed Blasto Pulse Docker image. You do not need to clone a repository or build anything.
* For the Docker image, authenticate to Docker Hub, pin PULSE_IMAGE to your approved tag or digest and run `docker compose up -d --no-build`. Compose binds the host port to loopback and persists /data. The image contains only the minified application bundle and system runtime tools, with no TypeScript source or source maps. Minification cannot prevent inspection by a host administrator.
* On a VPS, AWS or Kubernetes, use one instance with persistent writable storage owned by UID 1000. Use a recreate deployment strategy. Terminate HTTPS at a trusted reverse proxy, preserve the external Host and Origin and restrict direct backend access. Limit body sizes and rate-limit authentication. SIGTERM and SIGINT drain HTTP connections. GET /healthz reports process liveness even while suspended. GET /api/health requires a valid license.
* Optional Cloudflare Turnstile uses TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY. Leave both empty to disable bot checks. Set both to protect browser auth and waitlist forms. TURNSTILE_REQUIRED=true fails closed if either key is missing. Keep the secret out of Git.
* For plain HTTP development set BLASTO_LOCAL_MODE=true and open http://localhost:8080. HTTP cookies omit Secure only on localhost, its subdomains, 127.0.0.1 and ::1. Local mode trusts loopback browser origins on those hosts. SameSite=Strict still applies, or SameSite=Lax with [shared sign-in](SETUP.md#shared-sign-in-with-blasto-core). Keep this disabled on public deployments.
* Workers store data in Hyperdrive with MySQL (recommended), D1 or PULSE, and objects in the optional R2_BUCKET binding. Set the same license variables in Wrangler or .dev.vars. See [Worker setup](SETUP.md).

## Admin integration contract

Pulse posts BLASTO_LICENSE_KEY as license_key and optional LICENSE_TENANT_ID as tenant_id to ADMIN_PUBLIC_URL/api/v1/licenses/checkin over HTTPS. Configure LICENSE_ED25519_PUBLIC_KEY with the base64url SPKI DER public key. Pulse verifies the Ed25519 signature over the first base64url segment of Admin’s signed field and checks tenant binding and Pulse or wildcard entitlement.

Only a verified active or grace manifest grants access. Reads refresh authorization after 60 seconds or at expiry, whichever comes first. Writes check in before execution and research checks again before saving results. There is no background scheduler. Pulse tolerates up to five minutes of clock skew on issuedAt. Transport failures, redirects and HTTP 408, 429 or 5xx permit a previously verified grant for the same Admin origin and license key until expiry or nextCheckInAt plus the signed offlineGraceHours, whichever comes first. LICENSE_OFFLINE_GRACE_HOURS caps offline grace (default 72). Offline retries occur on traffic after 30 seconds. Zero disables offline use. Without a usable grant during an outage, Pulse returns HTTP 503 LICENSE_UNAVAILABLE with Retry-After set to 30 seconds.

Invalid signatures, missing configuration, definitive denials and non-active statuses lock access. Authoritative denials clear the cached grant. Unreadable responses and bad signatures on HTTP 200 leave it intact. A blocked request retries Admin so renewal can take effect immediately. Pulse recognizes the permanent `free` plan. A Free workspace without Pulse or an active evaluation sees a calm evaluation card on GET / that invites an optional 14-day evaluation or an upgrade, with no card required and no listed prices. Other unpaid or suspended grants see the renewal page. Both pages link to the signed HTTPS renewUrl when it has no credentials, otherwise to /billing on Admin. Only the public icons at GET /repo-icons/{id}.svg and POST /api/auth/logout keep working, so people can still sign out. APIs return HTTP 402 with api_version 1, status suspended_unpaid, code LICENSE_SUSPENDED, error and renewUrl. No customer records are removed. The Free Vibe workspace continues uninterrupted. Keep outbound HTTPS available even for offline research. The app switcher lists entitled apps only and never adds upgrade rows.

## Persistence and mail

MySQL is recommended for self-hosted servers. Hyperdrive is a Cloudflare binding, so connect directly. Set these in .env:

```sh
STORAGE_BACKEND=mysql
DATABASE_URL=mysql://USER:PASSWORD@HOST:3306/DATABASE
```

Percent-encode special characters in the URL. The connection verifies TLS certificates and host names by default. Set NODE_EXTRA_CA_CERTS for a private certificate authority. Append `?sslmode=require` to encrypt without verification or `?sslmode=disable` on a trusted private network. The Docker image includes the driver. Use a dedicated database and a user with CREATE, SELECT, INSERT, UPDATE and DELETE. Run one instance. It holds the dataset in memory and stores changed keys in one transaction before responding. Conflicts return HTTP 409. Outages return HTTP 503 and recover on a later request.

SQLite uses SQLITE_PATH. PostgreSQL needs psql on PATH (included in Docker), a dedicated database and CREATE TABLE privileges. Set STORAGE_BACKEND=postgres and DATABASE_URL to a percent-encoded PostgreSQL URL including username, password, host and database. Supported options are sslmode (default prefer, use verify-full for remote databases) and sslrootcert. The adapter loads a single JSON snapshot from pulse_state and saves changed state with a revision check before responding. It serializes requests, holds the dataset in memory and has a 64 MiB client read limit. Use small installations with one writer. A write conflict reloads the persisted snapshot and returns HTTP 409. Back up the database and object volume together before upgrades. Switching backends does not migrate data.

Object storage is reserved for attachments. Use a private directory or configure path-style S3/MinIO with an endpoint origin, bucket, region and dedicated access keys. Use HTTPS outside a trusted local network. For mail configure implicit TLS with SMTP_SECURE=true and AUTH PLAIN, or use an unauthenticated private SMTP relay with SMTP_SECURE=false. STARTTLS is unsupported. See .env.example for all variables and SETUP.md for optional Core and Vibe connections.

## Cross-app switcher

Set public web origins in the Worker variables or server environment. Use
`COMMAND_CENTER_URL`, `CORE_URL` (falls back to `CORE_SSO_URL`), `VIBE_URL`,
`PULSE_URL`, `BOTS_URL` and `ADMIN_PUBLIC_URL`. Include the Pulse origin
for the current-app row. A signed license manifest can supply tenant
`instance_urls` by app ID to override these settings. Use HTTPS origins
without paths, credentials, queries or fragments. With `BLASTO_LOCAL_MODE=true`,
HTTP also works on localhost and 127.0.0.1.

The authenticated `GET /api/app-switcher` returns the six Blasto apps in
canonical order when each destination URL resolves. Signed `instance_urls`
win, then the environment origins above. On `*.dev.blasto.dev` or
`*.blasto.dev`, missing origins fall back to the sibling host on that
same environment. Localhost and other hosts default to the production
siblings. The page keeps those server-resolved destinations, including an
explicit sibling on another environment. A signed license limits the list
to its products. Admin is not a licensed product, so it is always listed.
Opening Admin still requires one of the Core permissions `admin:read`,
`admin:operate` or `admin:admin`.

People who are signed out see all six apps for the environment in the page
address. `*.dev.blasto.dev` pages link to development and every other host
links to production. The same list appears when the apps cannot be loaded.

On desktop, the nine-dot switcher is at the far left of the header. On
phones, the menu button takes its place and lists the same apps. Use
Cmd/Ctrl + K to search when two or more destinations exist.
Sign-in, foreground refresh and the browser event `entitlements-changed`
reload the list. Switching opens the configured origin and leaves authentication
to the destination's Core sign-in flow.
