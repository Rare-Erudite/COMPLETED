# MODEL_ROUTING_AND_FAILOVER_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Routing (`gateway/router.ts`)
1. An explicit model id wins if it is free-eligible and in quota.
2. Otherwise the task kind picks the best free model by capability score
   (reasoning, coding, agentic, vision, research, documents, offline).
3. Remaining free, configured, in-quota models form the failover chain, ordered
   by task fit then provider priority.
4. Local inference is always last.

Provider priority is configurable via `RARE_PROVIDER_PRIORITY`
(default: groq, cloudflare, openrouter, ollama-cloud, gemini, local).

## Failover (`gateway/ModelGateway.ts`)
- Bounded to `maxAttempts` (default 4).
- On `auth` error the provider is marked failed and skipped for the session.
- On `rate_limit`/`quota` the provider's window is marked spent.
- After all remote free models fail, local inference is tried.
- If nothing works, a typed `GatewayError` is thrown — success is never reported
  when inference failed.

## Zero-cost enforcement
- `freeEligible=false` models are refused at routing and again at send time.
- `QuotaLedger.canSpend()` returns false for paid-only providers (limit 0).
- No code path upgrades a provider, buys credits, or falls back to a paid model.

## Tests (all passing, `tests/test_gateway.ts`)
- Failover from a failing provider to the next free one (reported, not hidden).
- A paid model is refused even when explicitly requested (adapter never called).
- Quota exhaustion stops a provider (adapter never called).
- Provider priority orders the chain.
