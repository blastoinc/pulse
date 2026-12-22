# Blasto Pulse

Read AGENTS.md for repository conventions and docs/SETUP.md for integration assumptions. The entry point is src/index.ts. Keep routing in src/app.ts, service calls in src/core_client.ts, account operations in src/auth.ts and deterministic planning logic in src/research.ts. The self-contained UI in src/ui.ts is served directly by PulseApp.

Use test/pulse.test.js for offline regression coverage. Mock external calls and keep production credentials out of fixtures.

## Internationalization

Every PR must localize all user-facing copy in both en and es under src/i18n/locales with 100% key and placeholder parity. Use src/i18n/datetime.ts for English and Spanish dates and times. Never hardcode English formats or display raw ISO timestamps. Preserve API v1 values and preference precedence from spec/i18n.json. Run npm run test:i18n on Node 22 and verify both languages in both themes.

## Help and documentation

The authenticated reader and assistant use src/help.ts and the frozen doc.* entries in both locale catalogs. Update both translations when a workflow changes. Preserve #help/docs, #help/assistant and their ?help= equivalents for desktop clients. Keep the personal Help connection separate from deployment research credentials. Mock Blasto Core in test/pulse.test.js and cover disconnected operation.

## Deployment

Keep both src/index.ts and src/server.ts behind src/runtime.ts before PulseApp construction. Gate any future scheduled work with the same signed authorization. Local mode changes only loopback transport behavior. Keep host imports isolated, preserve the synchronous storage contract and ship minified bundles without maps. See docs/self-hosting.md and test/runtime.test.js.
