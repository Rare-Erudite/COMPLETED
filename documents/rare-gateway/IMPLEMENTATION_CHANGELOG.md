# IMPLEMENTATION_CHANGELOG

## `db59240` — live model discovery + mandated reports

- `ModelGateway.discoverModels()` runs once per process before the first
  request. A retired model id is replaced by one the account can actually call.
- 17 mandated report documents added under `documents/rare-gateway/`.
- Suite: 105 checks, `tsc` clean.

## `34f5850` — keep-alive race + model cooldown

- **Real defect fixed:** `httpServer.keepAliveTimeout` was Node's 5 s default
  while undici keeps a socket pooled longer. The server closed sockets the client
  was about to reuse, failing requests with `UND_ERR_SOCKET: other side closed`.
  This surfaced as a spurious "fetch failed" mid-suite and looked like a product
  bug. Now 65 s / `headersTimeout` 66 s.
- A model that times out is demoted for 10 minutes instead of paying the same
  timeout on every request (observed: `gemini-3.8-flash` 30 s vs `3.6-flash`
  1.1 s).
- Test harness retries transient socket errors and records the server's exit
  code/signal, so a crash is no longer indistinguishable from a flaky socket.
- The long-audio fixture's bitrate is bounded so the suite stays inside the
  2 GB container limit.

## `6774bc9` — multi-provider gateway

- Four new adapters: Hugging Face, Cerebras, SambaNova, NVIDIA NIM (12 total).
- Groq Qwen id corrected to `qwen/qwen3.8-27b`; vision + parallel-tool metadata.
- Multi-window quota: per-minute, per-day, token and neuron budgets.
- Router: health-first ranking, capability/vision matching, latency tie-break.
- Gateway: latency EMA, health-aware skipping, streaming failover, `testProvider`.
- **Streamed chat now goes through the gateway.** It previously called
  `gemini.generateStream()` directly, so GPT-OSS 120B was never used for chat.
- New endpoints: `/api/v1/gateway/audit`, `/api/v1/gateway/test`; `/select` now
  persists the choice across restarts.
- `ProviderHubView` rebuilt as a real model-management interface.
- 24 gateway tests.

## `9ba961d` — documentation

- Initial gateway documentation.

## `74c98bf` — gateway core

- `types.ts`, `quota.ts`, `audit.ts`, `router.ts`, `ModelGateway.ts`, `index.ts`.
- Eight adapters: Groq, Cloudflare, OpenRouter, Ollama Cloud, Gemini, Anthropic,
  OpenAI, local.
- `ProviderRegistry.generateOnline` routes through the gateway first.
- `/api/v1/gateway/{status,models,health,select}`.
