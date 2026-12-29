# Blasto Pulse

[Blasto Pulse](https://pulse.blasto.dev) helps teams find recurring problems and decide which ones deserve a pilot. It connects Blasto Core research with project planning in Blasto Vibe.

## Install

You do not need technical knowledge to install Blasto Pulse. At most, you need to know the domain you want to use, such as `pulse.example.com`. You should not need to copy or paste keys.

The [Blasto Stack Installer](https://github.com/blastoinc/stack-installer) is a separate product that handles the technical setup, in a window or from the command line. Blasto Node is also separate. It installs compute and the AI worker.

The installer chooses Hyperdrive with MySQL. Operators can still set the database in the manual setup notes.

Blasto ships as compiled packages, so you never clone a repository or build anything. To run the licensed Docker image on your own server, see [self-hosting](docs/self-hosting.md).

When Pulse is ready, open its address and create the owner account with your email, a password and your invite code.

## Develop the Blasto program

Pulse runs the same Blasto program on Workers and Node 22.18+. The repository includes `generated/blasto/program.wasm` so a checkout can run tests, Wrangler and Docker without a compiler. `generated/blasto/host.mjs` comes from the same build and sends the requests that a rule asks for. `generated/blasto/node.mjs` opens its database connections on Node. Wrangler imports the compiled module. The Docker build embeds its bytes in `pulse.mjs`.

To change the rules in `blasto/`, use Rust with the WASI Preview 1 target and Blasto built from commit `b3ffc729` of [blastoinc/blasto](https://github.com/blastoinc/blasto) or newer. Blasto 0.8.0 cannot build it, because rules now send their own web requests and that feature is not in a release yet. Set `BLASTO_BIN` to the compiler executable if it is outside your PATH.

```sh
export PATH="$HOME/.cargo/bin:$PATH"
rustup target add wasm32-wasip1
npm run test:blasto
npm run build:blasto
npm run test:i18n
npm test
node scripts/verify-compiled.mjs
python3 scripts/blastospec_coverage.py
```

The Blasto tests run on native and WASI targets. Commit the regenerated module and checksums with their sources. CI checks them with `node scripts/build-blasto.mjs --check`. The program holds Pulse's routing, sign-in, licensing, research and guardrail rules. The TypeScript host handles storage, network requests, cryptography and localized text. Each synchronous call uses fresh WASI memory. If the program fails or gives an unexpected answer, Pulse refuses the request.

## Run locally

This section is for Blasto developers working in this repository.

See [self-hosting](docs/self-hosting.md) for Docker, MySQL, PostgreSQL and localhost HTTP. Configure a signed commercial license before starting any runtime.

Use Node 22 and npm. The development and deployment scripts invoke Wrangler through npx. Pulse has no runtime packages. Blasto talks to MySQL itself, through Hyperdrive on Workers and directly from Node.

```sh
npm ci
npm run typecheck
npm test
npm run dev
```

To run the Node server from source, use Node 22.18 or newer and run `node --env-file=.env src/server.ts`. To build and run a local image, use `docker compose up -d --build --pull never`.

Open the local URL and create the owner account. Offline research requires no Core or Vibe keys. License checks still apply.

## Invite-only signup

Open Pulse and enter an invite code to create the owner account. Additional accounts also require an invite. Existing users can sign in and reset passwords as before. To request an invitation, use the signup form or [join the waitlist](https://blasto.dev/#waitlist).

For operators: provision the same Worker secret `BLASTO_INVITE_SERVICE_SECRET` on Pulse and Admin. Send it only to Admin redemption in `X-Blasto-Service-Secret` with manual redirects and no browser headers. Never expose it to clients or commit it. Without the secret or the local/CI override, setup and registration return 503 `INVITE_SERVICE_UNAVAILABLE`. Login and recovery remain available. Admin 401 and 503 also return this 503 error. On 429 `RATE_LIMITED`, wait for the number of seconds in `Retry-After` before trying again.

Pulse sends the code, email and product name to Blasto Admin at `ADMIN_API_URL`, falling back to `BLASTO_ADMIN_URL` and then `https://admin.blasto.dev`. Each successful redemption consumes a use. For offline development or CI only, set `BLASTO_INVITE_CODES` locally to a comma-separated list of reusable uppercase codes. Leave it unset in production and keep local values out of Git. Waitlist submissions always require Admin.

Both `POST /api/auth/setup` and `POST /api/auth/register` accept `invite_code` or `inviteCode`. Public clients can submit JSON with `name` and `email` to `POST /api/v1/waitlist` or `POST /api/waitlist`. Both support credential-free CORS and return a pending request under `data.request`.

Optional Cloudflare Turnstile is off unless `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set. When enabled, browser auth and waitlist posts must include a valid `cf-turnstile-response`. See [setup](docs/SETUP.md#optional-cloudflare-turnstile).

1. In **Discover**, describe a task, such as a clinic manager coordinating referrals. Identify the budget holder and available evidence.
2. In **Opportunities**, filter by run. Try **Devil’s Advocate** to plan a seven-day test of the riskiest assumptions.
3. Open an opportunity to refine the suggested decisions, save and export Markdown. Each section counts once when it has a saved choice or a note.
4. Choose **Send to Vibe** on the opportunity. This downloads a JSON bundle with an embedded Markdown brief or imports it directly when connected.
5. Use **Settings** to configure messages, share a project and open Blasto Core for approvals and stop.

## Interpreting results

The Pulse Score is the rounded weighted mean of five signals on a 0-100 scale. Pain severity contributes 30%, frequency and willingness to pay 20% each, market gap and build feasibility 15% each. Missing signals start at 50. Each idea is a feature for an existing product or an entire system. When Blasto Core cannot answer, runs show general starter ideas with fixed score estimates and evidence to gather. These are not research about your workflow. Record actual findings before making a build decision.

## Architecture

A Cloudflare Worker routes requests to one PulseDO, which stores data in the selected database or in its own SQLite storage. PulseApp uses synchronous KV storage with workspace checks on each resource. The same router runs in Node tests with a Map adapter. One instance simplifies cross-account sharing. List operations scan by prefix, so larger installations should benchmark dataset sizes before rollout.

See [setup, database configuration and API examples](docs/SETUP.md) and the [Blasto v5 service contract](spec/service.blastospec). The JSON API version is 1.

Blasto Inc · [blasto.dev](https://blasto.dev) · [blastoinc/pulse](https://github.com/blastoinc/pulse)
