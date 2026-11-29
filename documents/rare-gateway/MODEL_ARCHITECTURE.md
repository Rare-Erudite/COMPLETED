# MODEL_ARCHITECTURE

Branch: `feat/central-model-gateway` · Commit: `5536245` · Date: 2026-11-29

## Shape

```
Android app / Web UI
        │  (HTTPS, session cookie + CSRF)
        ▼
RARE backend (server.ts)
        │  providerRegistry.generateOnline()
        ▼
Central Model Gateway (src/server/gateway)
        │  router → quota → adapter
        ▼
Groq · Cloudflare Workers AI · OpenRouter · Ollama Cloud · Gemini · Anthropic · OpenAI · Local
```

The gateway is the single path to every model. The frontend and the Android app
never call a provider directly; all provider secrets stay server-side.

## Components

| File | Responsibility |
|---|---|
| `gateway/types.ts` | One `ProviderAdapter` interface, `ModelDescriptor`, `GatewayRequest/Response`, truthful `ConnectionState`. |
| `gateway/quota.ts` | Free-tier policy per provider + `QuotaLedger` that refuses spend past the limit. |
| `gateway/audit.ts` | Per-request audit trail with secret redaction. |
| `gateway/router.ts` | Task/capability/priority routing; never returns a paid model. |
| `gateway/ModelGateway.ts` | Orchestrator: eligibility, bounded failover, status, health. |
| `gateway/adapters/*` | One adapter per vendor wire format. |
| `gateway/index.ts` | Factory that registers every adapter. |

## Guarantees enforced in code
- A model with `freeEligible=false` is never sent a request.
- A provider whose free quota is exhausted is skipped, not retried.
- Failover is bounded (`maxAttempts`, default 4) and only moves to another free provider.
- The response always names the model that actually answered.
- Every attempt is recorded; secrets are redacted before logging.
