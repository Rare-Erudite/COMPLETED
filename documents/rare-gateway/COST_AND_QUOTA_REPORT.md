# COST_AND_QUOTA_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Free-tier policies (`gateway/quota.ts`)

| Provider | Unit | Window | Limit | Source |
|---|---|---|---|---|
| Groq | requests | day | 1,000 | Free tier GPT-OSS 120B |
| Cloudflare | neurons | day | 10,000 | Workers AI Free plan |
| OpenRouter | requests | day | 50 | free variants |
| Ollama Cloud | requests | day | 1,000 | Free plan |
| Gemini | requests | day | 1,500 | free tier |
| Anthropic | requests | day | **0** | paid only |
| OpenAI | requests | day | **0** | paid only |
| Local | requests | day | unlimited | host |

## Enforcement
- Spend is recorded **before** the request, so a crash cannot under-count.
- `canSpend()` refuses a provider at or over its limit.
- Paid-only providers (limit 0) can never spend.
- The ledger can persist to `RARE_QUOTA_LEDGER_PATH` so a restart does not reset
  a daily counter.

## Guarantee
No code path upgrades a provider, buys credits, enables billing, or falls back to
a paid model. This is enforced in `ModelGateway.generate()` and `QuotaLedger`.

## Owner action
The documented limits should be confirmed against the live account after keys are
supplied; the status surface reports the configured limit and current usage.
