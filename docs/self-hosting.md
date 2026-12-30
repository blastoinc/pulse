# Self-hosting Blasto Pulse

This page is for operators who run Pulse on their own servers. If you are not technical, start with [installation](SETUP.md#install-with-the-blasto-stack-installer). The separate [Blasto Stack Installer](https://github.com/blastoinc/stack-installer) handles these steps in GUI or CLI mode. Blasto Node installs compute and the AI worker.

Blasto Pulse is free. It needs no license, no account with Blasto and no login to download. Your AI provider, Cloudflare or MySQL host may still charge you.

## Launch

* For the Docker image, get [docker-compose.yml](../docker-compose.yml) and copy [.env.example](../.env.example) to `.env` next to it. Restrict who can read `.env`. Set BLASTO_SETUP_CODE to a long random code and PULSE_URL to the address of Pulse. Pin PULSE_IMAGE to a [published version](https://github.com/blastoinc/pulse/pkgs/container/pulse) and run `docker compose up -d --no-build`. Compose binds the host port to loopback and persists /data.
* Without Compose, run the same image with `docker run`:

  ```sh
  docker run -d --name pulse --restart unless-stopped --env-file .env -e HOST=0.0.0.0 -e PORT=8080 \
    -e SQLITE_PATH=/data/pulse.sqlite -e OBJECT_STORAGE_PATH=/data/objects \
    -p 127.0.0.1:8080:8080 -v pulse-data:/data ghcr.io/blastoinc/pulse:latest
  ```

* To build the image yourself, clone [blastoinc/pulse](https://github.com/blastoinc/pulse) and run `docker compose up -d --build --pull never`. The image contains only the minified application bundle and system runtime tools, with no TypeScript source or source maps.
* Open Pulse and create the owner account with the setup code. Registration is closed after that. See [accounts](SETUP.md#the-first-owner).
* To update, read the [release notes](https://github.com/blastoinc/pulse/releases), back up /data, change PULSE_IMAGE and run `docker compose pull && docker compose up -d --no-build`. Pulse never updates itself and never looks for updates.
* On a VPS, AWS or Kubernetes, use one instance with persistent writable storage owned by UID 1000. Use a recreate deployment strategy. Terminate HTTPS at a trusted reverse proxy, preserve the external Host and Origin and restrict direct backend access. Limit body sizes and rate-limit authentication. SIGTERM and SIGINT drain HTTP connections. GET /healthz reports process liveness. GET /api/health also reads the database.
* Optional Cloudflare Turnstile uses TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY. Leave both empty to disable bot checks. Set both to protect browser auth forms. TURNSTILE_REQUIRED=true fails closed if either key is missing. Keep the secret out of Git.
* For plain HTTP development set BLASTO_LOCAL_MODE=true and open http://localhost:8080. HTTP cookies omit Secure only on localhost, its subdomains, 127.0.0.1 and ::1. Local mode trusts loopback browser origins on those hosts. SameSite=Strict still applies, or SameSite=Lax with [shared sign-in](SETUP.md#shared-sign-in-with-blasto-core). Keep this disabled on public deployments.
* Workers store data in Hyperdrive with MySQL (recommended), D1 or PULSE, and objects in the optional R2_BUCKET binding. Set the same variables in Wrangler or .dev.vars. See [Worker setup](SETUP.md).

## Requests that Pulse sends

Pulse sends no usage data, license checks or other requests to Blasto. It contacts only the services that you configure, such as Core, Vibe, your database and your mail server, and the public sources that research reads: Reddit, Hacker News, GitHub, Stack Overflow, the App Store and the US Federal Register.

Older installations may still have license or Admin settings such as BLASTO_LICENSE_KEY and ADMIN_PUBLIC_URL. Pulse ignores them, so you can delete them. Stored records stay in the database and are no longer read.

## Persistence and mail

MySQL is recommended for self-hosted servers. Hyperdrive is a Cloudflare binding, so connect directly. Set these in .env:

```sh
STORAGE_BACKEND=mysql
DATABASE_URL=mysql://USER:PASSWORD@HOST:3306/DATABASE
```

Percent-encode special characters in the URL. The connection verifies TLS certificates and host names by default. Set NODE_EXTRA_CA_CERTS for a private certificate authority. Append `?sslmode=require` to encrypt without verification or `?sslmode=disable` on a trusted private network. No driver is needed. Use a dedicated database and a user with CREATE, SELECT, INSERT, UPDATE and DELETE. Run one instance. It holds the dataset in memory and stores changed keys in one transaction before responding. Conflicts return HTTP 409. Outages return HTTP 503 and recover on a later request.

SQLite uses SQLITE_PATH. PostgreSQL needs psql on PATH (included in Docker), a dedicated database and CREATE TABLE privileges. Set STORAGE_BACKEND=postgres and DATABASE_URL to a percent-encoded PostgreSQL URL including username, password, host and database. Supported options are sslmode (default prefer, use verify-full for remote databases) and sslrootcert. The adapter loads a single JSON snapshot from pulse_state and saves changed state with a revision check before responding. It serializes requests, holds the dataset in memory and has a 64 MiB client read limit. Use small installations with one writer. A write conflict reloads the persisted snapshot and returns HTTP 409. Back up the database and object volume together before upgrades. Switching backends does not migrate data.

Object storage is reserved for attachments. Use a private directory or configure path-style S3/MinIO with an endpoint origin, bucket, region and dedicated access keys. Use HTTPS outside a trusted local network. For S3, Blasto signs a link that works for one file and one minute, and the server sends the file with it. A file in S3 can have up to 5 GB. A file in R2 can have up to 3 MiB. For mail configure implicit TLS with SMTP_SECURE=true and AUTH PLAIN, or use an unauthenticated private SMTP relay with SMTP_SECURE=false. STARTTLS is unsupported. Blasto sends the mail and checks the certificate of an encrypted server. See .env.example for all variables and SETUP.md for optional Core and Vibe connections.

## Cross-app switcher

Set the public address of each app in the Worker variables or server environment. Use
`COMMAND_CENTER_URL`, `CORE_URL` (falls back to `CORE_SSO_URL`), `VIBE_URL`,
`PULSE_URL` and `BOTS_URL`. Use HTTPS origins without paths, credentials, queries
or fragments. With `BLASTO_LOCAL_MODE=true`, HTTP also works on localhost and
127.0.0.1.

Pulse serves its own scripts and styles from `/assets`. Each address names its content, so a browser downloads a file once and again only after an update. A proxy in front of Pulse should keep the `Cache-Control` headers as they are. The page and every API answer use `no-store` and must not be cached.

The authenticated `GET /api/app-switcher` returns each Blasto app that has a safe
address, in a fixed order. An app without an address is left out. Without
`PULSE_URL`, Pulse uses the address of the page for itself. Only pages on
`blasto.dev` and `dev.blasto.dev` also know the hosted apps of the same
environment. Pulse on your own domain never links to them by default.

People who are signed out see no other apps on your own domain. The list is
hidden while it has fewer than two apps.

On desktop, the nine-dot switcher is at the far left of the header. On
phones, the menu button takes its place and lists the same apps. Use
Cmd/Ctrl + K to search when two or more destinations exist.
Signing in and returning to the page reload the list. Switching opens the configured origin and leaves authentication
to the destination's Core sign-in flow.
