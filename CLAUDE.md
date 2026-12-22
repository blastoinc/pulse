# Blasto Pulse

Read AGENTS.md for repository conventions and docs/SETUP.md for integration assumptions. The entry point is src/index.ts. Keep routing in src/app.ts, service calls in src/core_client.ts, account operations in src/auth.ts and deterministic planning logic in src/research.ts. The self-contained UI in src/ui.ts is served directly by PulseApp.

Use test/pulse.test.js for offline regression coverage. Mock external calls and keep production credentials out of fixtures.
