# IMPLEMENTATION_CHANGELOG

## `a006105` — fix(gateway): self-heal retired Gemini model ids; report 402 truthfully

Found by deploying and reading the live audit, not by guessing.

- `adapters/gemini.ts`: declares the current free Flash models newest-first
  (`gemini-3.8-flash`, `3.6-flash`, `3.5-flash-lite`, `3.1-flash-lite`,
  `3-flash-preview`, then the legacy 2.5 ids). Adds `discoverModels()` which
  refreshes from `/models`, keeping only `generateContent`-capable Flash/Gemma
  ids so discovery can never introduce a paid model.
- `ModelGateway.ts`: on a 404 / "no longer available", calls the adapter's
  `discoverModels()` so the next request uses a live model.
- `openai-compatible-base.ts`: 402 now reads "has no free credit for this model"
  instead of the misleading "refused by policy".

## `6774bc9` — feat(gateway): multi-provider free-tier gateway

- **New adapters:** `huggingface.ts`, `cerebras.ts`, `sambanova.ts`,
  `nvidia.ts`. Twelve providers total.
- **Groq:** Qwen id corrected to `qwen/qwen3.8-27b`; vision + parallel-tool
  metadata; model ids overridable by env.
- **Quota:** `QuotaLedger` now tracks per-minute requests, per-day requests,
  tokens per day/minute and Cloudflare neurons per day.
- **Router:** health-first ranking (a failing provider sinks below a healthy
  one), capability/vision matching, latency tie-break at >250 ms.
- **Gateway:** latency EMA per provider, health-aware skipping, streaming
  failover, `testProvider()`, persisted preferred model.
- **Chat path:** `ProviderRegistry.streamOnline()` added; the SSE handler in
  `server.ts` now uses it. Previously it called `gemini.generateStream()`
  directly, bypassing the gateway — so GPT-OSS 120B was never used for streamed
  chat.
- **Endpoints:** `GET /api/v1/gateway/audit`, `POST /api/v1/gateway/test`
  (developer-gated), `POST /api/v1/gateway/select` now accepts `modelId` and
  persists the choice in `app_settings`.
- **UI:** `ProviderHubView.tsx` rebuilt — primary-intelligence panel, provider
  cards with truthful state and quota, test button, model catalogue, recent
  requests, local runtimes.
- **Client:** `src/api.ts` public-path list now includes the gateway read-only
  routes (a test caught this).
- **Tests:** 24 gateway checks.

## `9ba961d` — docs

## `74c98bf` — gateway core

Types, quota, audit, router, ModelGateway, index, eight adapters, registry
wiring, endpoints, UI section, env vars.
