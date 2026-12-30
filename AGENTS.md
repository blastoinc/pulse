# Blasto Pulse development

Keep the default Worker dependency-free at runtime. The opt-in Hyperdrive entry point adds no packages. Use type-only imports for models. Keep Cloudflare runtime imports out of the Node application path. Exercise PulseApp using a synchronous KV adapter.

Maintain JSON API version 1 and update spec/service.blastospec when adding routes. Test workspace boundaries including shared resources. Preserve explicit offline provenance and keep credentials out of API responses and source control.

Run npm ci, npm run typecheck and npm test on Node 22. Verify UI changes in both themes.

## Internationalization

Every PR must localize all user-facing copy in both en and es under src/i18n/locales with 100% key and placeholder parity. Use src/i18n/datetime.ts for English and Spanish dates and times. Never hardcode English formats or display raw ISO timestamps. Preserve API v1 values and preference precedence from spec/i18n.blastospec. Run npm run test:i18n on Node 22 and verify both languages in both themes.

## Help and documentation

Ship the six articles in both locale catalogs with matching IDs. Update the release stamp in blasto/help.blasto and spec/service.blastospec together. Keep retrieval local and use only the signed-in user's origin-bound Blasto Core token for Help. Never include credentials in snapshots, chat storage or responses. Exercise both Help views in each language and theme in CI.

## Deployment

Keep both src/index.ts and src/server.ts behind src/runtime.ts before PulseApp construction. Local mode changes only loopback transport behavior. Keep host imports isolated, preserve the synchronous storage contract and ship minified bundles without maps. See docs/self-hosting.md and test/runtime.test.js.

## Compiled-only distribution

Ship customers only compiled, minified bundles through the Docker image and Cloudflare Worker. Never include src/, TypeScript files or source maps. Copy only pulse.mjs from the build stage into the Docker runtime stage. Keep minify true and upload_source_maps false in wrangler.jsonc and deploy with --minify. CI enforces this with scripts/verify-compiled.mjs. Update the check and distribution in spec/service.blastospec together with any packaging change.

## Database

Offer D1 and Hyperdrive with MySQL at setup and recommend Hyperdrive with MySQL. Keep the option IDs, bindings and settings in src/storage_options.ts, scripts/setup.js and spec/service.blastospec aligned. Network databases go through hosted() in src/runtime.ts, which stores changes before responding. Keep SQL for MySQL in blasto/mysql.blasto and send it through blasto:mysql, which needs no package and uses no prepared statements. Keep SQL for D1 in blasto/d1.blasto and send it through blasto:sql, with at most 100 values in one statement. Keep each call within its limits: 1 MiB, 20 calls and 1,024 list items. Keep unset STORAGE_BACKEND on existing storage. Cover adapters with test/database_contract.js. Keep commands, keys and setting names out of in-app setup copy. Technical setup belongs to blastoinc/stack-installer and the manual sections of docs.

## Trust and Guardrails

Follow the Blasto Core v1 contract in blastoinc/core/spec/trust-guardrails.blasto.blastospec. Gate every operation on discovery and its feature flags. Keep management calls on the signed-in account's origin-bound bearer. Project shares never grant fleet access. Send a single signal per mapped incident and leave threshold decisions to Core. Never persist task tokens or retry decisions automatically. Cover unavailable Core, tenant boundaries and both localized Health views in CI.

## Free, without tracking

Blasto Pulse is free. Never add a license check, a trial, a plan, a payment lock, usage tracking or a request to a server that Blasto runs. GET /api/license/status keeps its constant answer for older apps. Ignore old license and Admin settings, and never read or delete the stored `_pulse_license` record.

## Accounts

Setup needs BLASTO_SETUP_CODE except in local mode on a loopback address. Registration stays closed until BLASTO_INVITE_CODES lists codes. admitAccount in blasto/auth.blasto decides both. src/auth.ts runs it before the password work, checks account availability again before writing and keeps that check and the writes synchronous. Compare codes in full, never log or store them, and keep the count of wrong codes in memory without addresses. Always send `invite_codes` and `setup_code_required` as booleans, because Pulse mobile shows Register when `invite_codes` is missing. Existing accounts sign in and reset passwords without a code. Both waitlist paths answer 410 WAITLIST_CLOSED and read nothing.

## Shared sign-in with Blasto Core

Keep the Core OpenID Connect rules in blasto/sso.blasto and their I/O in src/core-sso.ts, and match cloudflare/src/idp.ts in blastoinc/core. CORE_SSO_URL turns it on. Without it, local accounts must work unchanged. Core decides access and permissions, so check sessions with /introspect and fail closed when Core is unreachable. Never log or return the client secret, passwords or Core session IDs. Reject Core access tokens issued for other apps. Keep new mutating routes behind the viewer check in blasto/routes.blasto. Update core_sso in spec/service.blastospec with any change and cover it with a mocked Core in test/sso.test.js.

## Language Requirement (Blasto Only)

All Cloudflare Worker business logic in this repository must stay written in the **Blasto programming language**: `blasto/*.blasto`, compiled to `generated/blasto/program.wasm`. This covers routing, sign-in and session rules, Core token claims, account codes, research scoring and planning, Trust and Guardrails, bot checks, request and response shapes, error codes and security headers. Never move or rewrite these rules into TypeScript or JavaScript, and write new rules in Blasto.

TypeScript and JavaScript are limited to thin host shims (WebCrypto, `fetch`, URL and date parsing, Unicode case folding, storage adapters and migrations), UI templates, locale catalogs, the WASI bridge in `src/blasto-runtime.ts` and build or test tooling. Call rules through `ask` with an exact answer shape. A trap, invalid JSON or unexpected answer must refuse the request with 503. Never add a fallback that allows it.

After changing a rule, run `npm run build:blasto` and `npm run test:blasto`, commit every changed file in `generated/blasto/` with the source, and keep the rules named after `blasto` in `spec/service.blastospec` current. `test/rules.test.js` covers the fail-closed behavior.
