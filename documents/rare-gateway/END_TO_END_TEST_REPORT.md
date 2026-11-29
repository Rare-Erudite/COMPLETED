# END_TO_END_TEST_REPORT

Branch: `feat/central-model-gateway` · Commit: `74c98bf` · Date: 2026-11-29

## Automated suite
`npm test` → **exit 0**, "ALL AUTOMATED VERIFICATION TESTS PASSED SUCCESSFULLY".
Includes the new `tests/test_gateway.ts` and all pre-existing suites (chat
pipeline, research, documents, project build, orchestrator, MCP, OAuth, model
providers, rare-intelligence bridge, natural-language e2e, etc.).

## Typecheck
`npx tsc --noEmit` → **exit 0**.

## Gateway unit checks (15, all passing)
1. Reasoning task routes to the reasoning model.
2. Vision request routes to a vision model.
3. Explicit model selection honoured.
4. Provider priority orders the chain.
5. Failover reaches the next free provider and is reported.
6. A paid model is refused even when requested (adapter never called).
7. Quota exhaustion stops a provider (adapter never called).
8. Tool calls normalised through the response.
9. Streaming deltas delivered in order.
10. Unconfigured provider reports `requires_credentials` + exact env var.
11. Paid provider reports `paid_blocked`.
12. Quota ledger: paid-only providers can never spend.
13. Secret redaction removes key-shaped strings.
14. A rejected credential is recorded as `auth_failed`.
15. A 429 burns the remaining free window.

## Live endpoint checks (running server, port 45999)
- `GET /api/v1/gateway/status` → 8 providers with truthful states:
  groq/cloudflare/openrouter/ollama-cloud/gemini `requires_credentials`,
  local `connected_untested`, anthropic/openai `paid_blocked`.
- `GET /api/v1/gateway/models` → 15 models, 1 eligible (local only).
- `GET /api/v1/gateway/health` → per-provider reachability, each naming the
  exact missing env var.
- `POST /api/v1/gateway/select` → `401` without a session (correctly gated).

## Egress re-test (previously blocked)
| Host | Previous | Now |
|---|---|---|
| `generativelanguage.googleapis.com` | 502 proxy block | `403` (real auth response) |
| `api.openai.com` | 502 proxy block | `401` (real auth response) |
| `api.groq.com` | — | `401` (reachable) |
| `openrouter.ai` | — | `200` (reachable) |

The egress block is gone. These are genuine auth responses, not proxy failures.

## Not run
- Live inference against Groq/Cloudflare/OpenRouter/Ollama Cloud/Gemini — no
  valid key is present in this environment.
- Physical Android device tests.
