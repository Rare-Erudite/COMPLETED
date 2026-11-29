# END_TO_END_TEST_REPORT

## Automated

| Command | Result |
|---|---|
| `npx tsc --noEmit` | exit 0, no errors |
| `npm test` | exit 0 — "ALL AUTOMATED VERIFICATION TESTS PASSED" |
| `tests/test_gateway.ts` | 24 checks, all pass |

### Gateway checks (24)

1. routes to the primary free model
2. failover reaches the next free provider and is reported
3. a paid model is refused even when requested (adapter never called)
4. quota exhaustion stops a provider (adapter never called)
5. a rejected credential is recorded as auth_failed
6. streaming yields deltas and a done marker
7. audit redacts secrets
8. status reports truthful states
9. health probes a configured provider
10. a 429 burns the remaining free window
11. the per-minute cap stops a provider before the daily cap
12. the daily token budget is enforced independently
13. a new day window resets the counters
14. all 12 providers registered; 27 free-eligible models
15. GPT-OSS 120B and Qwen 3.8 27B are in the Groq catalogue
16. a vision request skips a text-only provider
17. streaming fails over to the next free provider
18. a preferred model is honoured and a paid one is refused at selection
19. testProvider proves a provider and marks it connected_tested
20. an unhealthy provider sinks below a healthy one
21. session bootstrap: gateway status/models/health are public, select/test are not
22. (plus the pre-existing routing/quota/audit assertions)

## Live (Vercel preview, commit `6774bc9`)

| Probe | Result |
|---|---|
| `GET /api/v1/gateway/status` | 12 providers, truthful states, 24 models |
| `GET /api/v1/gateway/models` | 24 models, 3 eligible at that moment |
| `GET /api/v1/gateway/health` | gemini + huggingface credentials accepted |
| `POST /api/v1/chat` (guest session) | real model answer returned |
| `GET /api/v1/gateway/audit` | real attempt records with per-provider errors |

## What the live run proved

- The deployed runtime reads the Vercel credentials correctly.
- The gateway is reachable and returns truthful state before sign-in.
- The chat path answers with a real model.
- The audit log records exactly which provider failed and why.

## What the live run found (and what was fixed)

- Gemini `2.5-flash` / `-flash-lite` → 404 retired. Fixed in `a006105`.
- Hugging Face → 402 no credit, previously mislabelled. Fixed in `a006105`.

## Not verified

- **Real inference on Groq / Cerebras / Cloudflare / SambaNova / NVIDIA /
  OpenRouter / Ollama Cloud** — no credential exists. Their adapters are proven
  by unit tests with fake transports, not by a live call.
- **Hugging Face real inference** — credential valid, account has no credit
  (402). Not a code defect.
- **Android device** — no physical device; the APK was not built or signed.
- **Production** — the branch was deployed as a preview only; production still
  runs `main`.
