# Blasto Pulse

[Blasto Pulse](https://pulse.blasto.dev) helps teams find recurring problems and decide which ones deserve a pilot. It connects Blasto Core research with project planning in Blasto Vibe.

## Run locally

See [self-hosting](docs/self-hosting.md) for native Node, Docker, PostgreSQL and localhost HTTP. Configure a signed commercial license before starting any runtime.

Use Node 22 and npm. The development and deployment scripts invoke Wrangler through npx. The Worker has no runtime packages.

```sh
npm ci
npm run typecheck
npm test
npm run dev
```

Open the local URL and create the owner account. Offline research requires no Core or Vibe keys. License checks still apply.

1. In **Discover**, describe a task, such as a clinic manager coordinating referrals. Choose lenses and identify the budget holder and available evidence.
2. In **Opportunities**, filter by run or score. Try **Devil’s Advocate** to plan a seven-day test of the riskiest assumptions.
3. Open a **Worksheet**, refine the suggested decisions, save and export Markdown. Each section counts once when it has a saved choice or a note.
4. Choose **Send to Vibe** on the opportunity. This downloads a JSON bundle with an embedded Markdown brief or imports it directly when connected.
5. Use **Settings / Setup** to check connections, configure messages and share a project with an existing account.

## Interpreting results

The Pulse Score is the rounded weighted mean of five signals on a 0–100 scale. Pain severity contributes 30%, frequency and willingness to pay 20% each, market gap and build feasibility 15% each. Missing signals start at 50. Offline runs use deterministic estimates and propose evidence to gather. They do not collect live customer observations. Record actual findings before making a build decision.

## Architecture

A Cloudflare Worker routes requests to one SQLite-backed PulseDO. PulseApp uses synchronous KV storage with workspace checks on each resource. The same router runs in Node tests with a Map adapter. One instance simplifies cross-account sharing. List operations scan by prefix, so larger installations should benchmark dataset sizes before rollout.

See [setup and API examples](docs/SETUP.md) and the [Blasto v5 service contract](spec/service.json). The JSON API version is 1.

Blasto Inc · [blasto.dev](https://blasto.dev) · [blastoinc/pulse](https://github.com/blastoinc/pulse)
