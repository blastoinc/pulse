# Blasto Pulse development

Keep the Worker dependency-free at runtime. Use type-only imports for models. Keep Cloudflare runtime imports out of the Node application path. Exercise PulseApp using a synchronous KV adapter.

Maintain JSON API version 1 and update spec/service.json when adding routes. Test workspace boundaries including shared resources. Preserve explicit offline provenance and keep credentials out of API responses and source control.

Run npm ci, npm run typecheck and npm test on Node 22. Verify UI changes in both themes.

## Internationalization

Every PR must localize all user-facing copy in both en and es under src/i18n/locales with 100% key and placeholder parity. Use src/i18n/datetime.ts for English and Spanish dates and times. Never hardcode English formats or display raw ISO timestamps. Preserve API v1 values and preference precedence from spec/i18n.json. Run npm run test:i18n on Node 22 and verify both languages in both themes.

## Help and documentation

Ship the six articles in both locale catalogs with matching IDs. Update the release stamp in src/help.ts and spec/service.json together. Keep retrieval local and use only the signed-in user's origin-bound Blasto Core token for Help. Never include credentials in snapshots, chat storage or responses. Exercise both Help views in each language and theme in CI.

## Deployment

Keep both src/index.ts and src/server.ts behind src/runtime.ts before PulseApp construction. Gate any future scheduled work with the same signed authorization. Local mode changes only loopback transport behavior. Keep host imports isolated, preserve the synchronous storage contract and ship minified bundles without maps. See docs/self-hosting.md and test/runtime.test.js.
