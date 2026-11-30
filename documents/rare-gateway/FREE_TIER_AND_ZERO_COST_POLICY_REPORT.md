# FREE_TIER_AND_ZERO_COST_POLICY_REPORT

## The policy

RARE must never spend money on inference automatically. That is enforced in
code, in three independent places, not by convention.

### 1. `FREE_POLICY` (`src/server/gateway/quota.ts`)

One record per provider. `freeTier: false` marks a provider paid-only. Anthropic
and OpenAI are the only two, and both are `paid_blocked`.

### 2. The router (`src/server/gateway/router.ts`)

`isFreeEligible()` requires both `model.freeEligible` and
`FREE_POLICY[provider].freeTier`. `planRoute()` filters the catalogue through it
before ranking, so a paid model can never enter a chain.

### 3. The gateway (`src/server/gateway/ModelGateway.ts`)

- An explicitly requested paid model throws `PaidModelRefusedError` — no retry,
  no silent downgrade.
- A second guard inside the attempt loop refuses a paid model even if the router
  were ever changed to return one.
- `setPreferredModel()` refuses a paid model, so the persisted selection cannot
  be used to smuggle one in.

## Quota windows enforced

| Provider | Req/day | Req/min | Tokens/day | Tokens/min | Neurons/day |
|---|---|---|---|---|---|
| Groq | 1,000 | 30 | 200,000 | 8,000 | — |
| Cerebras | 1,000 | 30 | — | — | — |
| Cloudflare | 10,000 | — | — | — | 10,000 |
| SambaNova | 200 | — | — | — | — |
| NVIDIA NIM | 1,000 | — | — | — | — |
| OpenRouter | 50 | — | — | — | — |
| Hugging Face | 300 | — | — | — | — |
| Ollama Cloud | 500 | — | — | — | — |
| Gemini | 1,500 | 15 | — | — | — |
| Local | unlimited | — | — | — | — |

`QuotaLedger.canSpend()` checks every window before an attempt. A 429 calls
`exhaust()`, which burns the rest of the day window so RARE stops asking.

## What is never done

- No billing activation, no credit purchase, no paid tier enabled.
- No paid fallback when free providers fail — the request fails with a truthful
  503 instead.
- No infinite retry: at most 4 providers per request.
- No success reported when inference failed.

## OpenRouter specifically

Only `:free` model variants are declared in the catalogue. A paid variant is not
merely filtered — it does not exist in the model list, so it cannot be selected
by id either.
