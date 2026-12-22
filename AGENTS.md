# Blasto Pulse development

Keep the Worker dependency-free at runtime. Use type-only imports for models. Keep Cloudflare runtime imports out of the Node application path. Exercise PulseApp using a synchronous KV adapter.

Maintain JSON API version 1 and update spec/service.json when adding routes. Test workspace boundaries including shared resources. Preserve explicit offline provenance and keep credentials out of API responses and source control.

Run npm ci, npm run typecheck and npm test on Node 22. Verify UI changes in both themes.

## Internationalization

Every PR must localize all user-facing copy in both en and es under src/i18n/locales with 100% key and placeholder parity. Use src/i18n/datetime.ts for English and Spanish dates and times. Never hardcode English formats or display raw ISO timestamps. Preserve API v1 values and preference precedence from spec/i18n.json. Run npm run test:i18n on Node 22 and verify both languages in both themes.
