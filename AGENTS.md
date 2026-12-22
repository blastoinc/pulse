# Blasto Pulse development

Keep the Worker dependency-free at runtime. Use type-only imports for models. Keep Cloudflare runtime imports out of the Node application path. Exercise PulseApp using a synchronous KV adapter.

Maintain JSON API version 1 and update spec/service.json when adding routes. Test workspace boundaries including shared resources. Preserve explicit offline provenance and keep credentials out of API responses and source control.

Run npm ci, npm run typecheck and npm test on Node 22. Verify UI changes in both themes.
