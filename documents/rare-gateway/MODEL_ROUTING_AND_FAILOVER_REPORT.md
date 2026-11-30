# MODEL_ROUTING_AND_FAILOVER_REPORT

## Routing (`src/server/gateway/router.ts`)

`planRoute()` is pure — no network, no side effects. It returns an ordered chain
of free-eligible models.

Ranking precedence (after the health fix in `6774bc9`):

1. **Health** — a provider known to be failing (auth failure or unreachable)
   sinks below every healthy provider. This is what makes failover actually
   fail over instead of retrying a dead provider first.
2. **Provider priority** — Groq → Cerebras → Cloudflare → SambaNova → NVIDIA →
   OpenRouter → Hugging Face → Ollama Cloud → Gemini → local.
3. **Usable** — configured and inside quota before unusable.
4. **Latency** — when both providers have a measurement and differ by >250 ms,
   the faster one wins.
5. **Model priority** — the model's own declared order.

Task → capability mapping: `reasoning` → `reasoning`; `vision` → `vision`;
`tools` → `tools`; `coding`/`summarise`/`chat` → `text`. A request whose
capability no model declares falls back to all free text models rather than
failing.

## Failover (`ModelGateway.generate` / `.stream`)

1. Attempt the selected primary model.
2. Classify the failure: `ProviderAuthError` → remember `auth_failed`;
   `ProviderQuotaError` → `quota.exhaust()`; timeout/unreachable → mark
   unhealthy; anything else → try the next.
3. Check remaining free quota before each attempt.
4. Select the next eligible free provider from the chain.
5. Bounded: at most `maxAttempts` (default 4) providers per request.
6. If no remote free provider answers, `ProviderRegistry` falls back to the
   local chain (ONNX → Ollama → llama.cpp).
7. If nothing is available, a 503 with `GATEWAY_UNAVAILABLE` and the last error.

Streaming has the same guarantees: a provider that throws before emitting is
skipped, and the next free provider streams instead.

## Never

No upgrade, no credit purchase, no paid fallback, no infinite retry, no
reporting success when inference failed. A paid model request throws
`PaidModelRefusedError` and is never retried.

## Verified by test

- `failover reaches the next free provider and is reported`
- `streaming fails over to the next free provider`
- `an unhealthy provider sinks below a healthy one`
- `a 429 burns the remaining free window`
- `a rejected credential is recorded as auth_failed`
- `quota exhaustion stops a provider (adapter never called)`
- `a paid model is refused even when requested (adapter never called)`
