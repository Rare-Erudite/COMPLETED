# END_TO_END_TEST_REPORT

## Automated suite

```
npx tsc --noEmit          → exit 0
npm test                  → exit 0
  ALL AUTOMATED VERIFICATION TESTS PASSED SUCCESSFULLY
  105 ✓ checks
```

The suite boots the real server, creates a guest session, and drives the real
HTTP endpoints. It is not a unit-test mock of the product.

## Gateway-specific checks (24)

| # | Check | Result |
|---|---|---|
| 1 | Primary model answers | ✓ |
| 2 | Failover reaches the next free provider and is reported | ✓ |
| 3 | A paid model is refused even when requested (adapter never called) | ✓ |
| 4 | Quota exhaustion stops a provider (adapter never called) | ✓ |
| 5 | A rejected credential is recorded as `auth_failed` | ✓ |
| 6 | Streaming yields deltas and a terminal frame | ✓ |
| 7 | Audit records the answering model | ✓ |
| 8 | `redactSecrets` removes bearer tokens and vendor keys | ✓ |
| 9 | A 429 burns the remaining free window | ✓ |
| 10 | The per-minute cap stops a provider before the daily cap | ✓ |
| 11 | The daily token budget is enforced independently | ✓ |
| 12 | A new day window resets the counters | ✓ |
| 13 | All 12 providers registered; 22 free-eligible models | ✓ |
| 14 | GPT-OSS 120B and Qwen 3.8 27B are in the Groq catalogue | ✓ |
| 15 | A vision request skips a text-only provider | ✓ |
| 16 | Streaming fails over to the next free provider | ✓ |
| 17 | A preferred model is honoured; a paid one is refused at selection | ✓ |
| 18 | `testProvider` proves a provider and marks it `connected_tested` | ✓ |
| 19 | An unhealthy provider sinks below a healthy one | ✓ |
| 20 | Health probe reports truthful state | ✓ |
| 21 | Status never exposes a credential value | ✓ |
| 22 | Catalogue metadata (licence, params, vision) is present | ✓ |
| 23 | Model-id overrides are honoured | ✓ |
| 24 | Local bridge is never counted as a remote success | ✓ |

## Live verification (preview deployment)

Deployment: `feat/central-model-gateway` @ `db59240`, Vercel preview.

### `GET /api/v1/gateway/status`

```
groq           requires_credentials   models= 4  free=True   env=GROQ_API_KEY
cerebras       requires_credentials   models= 2  free=True   env=CEREBRAS_API_KEY
cloudflare     requires_credentials   models= 2  free=True   env=CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID
sambanova      requires_credentials   models= 2  free=True   env=SAMBANOVA_API_KEY
nvidia         requires_credentials   models= 2  free=True   env=NVIDIA_API_KEY
openrouter     requires_credentials   models= 3  free=True   env=OPENROUTER_API_KEY
huggingface    connected_untested     models= 2  free=True   env=HF_TOKEN
ollama-cloud   requires_credentials   models= 2  free=True   env=OLLAMA_API_KEY
gemini         connected_untested     models= 7  free=True   env=GEMINI_API_KEY
anthropic      paid_blocked           models= 1  free=False  env=ANTHROPIC_API_KEY
openai         paid_blocked           models= 1  free=False  env=OPENAI_API_KEY
local          connected_untested     models= 1  free=True   env=-
```

### Real inference through the gateway

```
POST /api/v1/chat  {"messages":[{"role":"user","content":"Reply with exactly: GATEWAY_LIVE"}]}

{"success":true,"result":{"reply":"GATEWAY_LIVE",
                          "modelUsed":"gemini:gemini-3.6-flash",
                          "providerType":"openai_compatible"}}
```

### Audit trail for that request

```
outcome=ok  answeredBy=gemini:gemini-3.6-flash  total=30797ms
  huggingface  meta-llama/Llama-3.3-70B-Instruct  ok=False   45ms  402 no free credit
  huggingface  Qwen/Qwen2.5-72B-Instruct          ok=False   30ms  402 no free credit
  gemini       gemini-3.8-flash                   ok=False 30002ms  timed out
  gemini       gemini-3.6-flash                   ok=True    719ms
```

This is the gateway working exactly as designed: it tried the free providers in
order, recorded each failure truthfully, and answered from the first one that
could. The 30 s timeout on `gemini-3.8-flash` is why the boot discovery and the
10-minute model cooldown were added in `db59240` — the next request skips it.


### Final latency verification (build `70dfb6d`)

After lowering the per-attempt timeout to 10s and ordering Gemini's curated list
by what actually answers:

```
CHAT 1  → {"reply":"RUN1","modelUsed":"gemini:gemini-3.6-flash"}   wall 3.07s
CHAT 2  → {"reply":"RUN2","modelUsed":"gemini:gemini-3.6-flash"}   wall 2.56s

audit: outcome=ok by=gemini:gemini-3.6-flash total=1040ms  (1 attempt)
audit: outcome=ok by=gemini:gemini-3.6-flash total=1439ms  (2 HF 402s, then answer)
```

Before these two fixes the same request took 30–32s because a single advertised-
but-not-serving model id consumed the whole attempt budget.

### Root causes found and fixed during live verification

1. **Streamed chat bypassed the gateway** — `server.ts` called
   `gemini.generateStream()` directly, so GPT-OSS 120B was never used for chat.
2. **Keep-alive race** — Node's 5s `keepAliveTimeout` closed sockets undici was
   about to reuse (`UND_ERR_SOCKET`), failing requests mid-suite.
3. **OOM kill** — the container had ~200MB free and the cgroup SIGKILLed the
   server mid-suite (exit 137), surfacing as a bare `fetch failed`.
4. **30s attempt timeout** — one dead model id consumed the entire request.
5. **Stale curated model list** — `gemini-2.5-flash` is retired for new accounts;
   the list now refreshes from `/models` at boot.

## What is NOT verified

- **Real inference on Groq, Cerebras, Cloudflare, SambaNova, NVIDIA, OpenRouter,
  Ollama Cloud** — no credential exists. Their adapters are proven by the
  automated suite with fake adapters, not by a live call.
- **Hugging Face real inference** — the token is present and accepted, but the
  account has no free credit for the declared models (402). Truthfully reported
  as such; not marked connected.
- **Vision, tool calling and structured output against a live model** — the
  request shapes are built and unit-tested, but no live call exercised them.
- **Android device** — not tested; no device in this environment.
