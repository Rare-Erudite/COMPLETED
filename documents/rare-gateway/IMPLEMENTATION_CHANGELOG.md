# IMPLEMENTATION_CHANGELOG

Branch: `feat/central-model-gateway` · Commit: `74c98bf` · Date: 2026-11-29

## Added
- `src/server/gateway/types.ts`
- `src/server/gateway/quota.ts`
- `src/server/gateway/audit.ts`
- `src/server/gateway/router.ts`
- `src/server/gateway/ModelGateway.ts`
- `src/server/gateway/index.ts`
- `src/server/gateway/adapters/openai-compatible-base.ts`
- `src/server/gateway/adapters/groq.ts`
- `src/server/gateway/adapters/cloudflare.ts`
- `src/server/gateway/adapters/openrouter.ts`
- `src/server/gateway/adapters/ollama-cloud.ts`
- `src/server/gateway/adapters/gemini.ts`
- `src/server/gateway/adapters/anthropic.ts`
- `src/server/gateway/adapters/openai.ts`
- `src/server/gateway/adapters/local.ts`
- `tests/test_gateway.ts`

## Modified
- `src/server/providers/ProviderRegistry.ts` — construct the gateway, route
  `generateOnline` through it first, expose `getGateway()`, and add
  `generateLocalOnly()` so the gateway's local bridge has exactly one code path.
- `server.ts` — add `/api/v1/gateway/status`, `/models`, `/health`, `/select`;
  register the three read-only routes as public alongside the provider-status
  routes.
- `src/components/ProviderHubView.tsx` — gateway status section.
- `.env.example` — document new provider env vars.
- `tests/run_all_tests.ts` — register the gateway suite.

## Defects found and fixed during the work
- Adapter import path (`./types.js` → `../types.js`) in the OpenAI-compatible base.
- Double local-model invocation: the gateway's local bridge duplicated the
  registry's own local fallback, breaking `test_model_providers`. Fixed in two
  steps — the local bridge now delegates into `generateLocalOnly`, and the
  gateway is skipped entirely when no remote provider is configured.
- The local bridge must never fall back to the rule-based offline engine: that
  made an "online" request look successful when no model ran. It now throws, and
  the caller reports unavailability honestly.
- Gateway status routes were behind the global session middleware, so the UI
  could not render truthful state before sign-in. Moved to the public set;
  `select` remains developer-gated.

## Totals
21 files changed, 2,455 insertions.
