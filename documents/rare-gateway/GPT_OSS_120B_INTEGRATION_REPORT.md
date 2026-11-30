# GPT_OSS_120B_INTEGRATION_REPORT

**Model:** `openai/gpt-oss-120b` · **Provider:** Groq · **Endpoint:** `https://api.groq.com/openai/v1`

## Implementation

- `src/server/gateway/adapters/groq.ts` declares it as `groq:openai/gpt-oss-120b`
  with `priority: 0` — first in the Groq chain and first in `PROVIDER_PRIORITY`.
- Capabilities: `text`, `reasoning`, `tools`, `streaming`. Context 131,072.
  Licence Apache-2.0, 117B parameters.
- `reasoning_effort` is forwarded from `GatewayRequest.reasoningEffort`
  (`openai-compatible-base.ts`), so reasoning effort is configurable per request.
- Tool calling: `tools` are mapped to the OpenAI `function` shape and tool calls
  are normalised back into `ToolCallRequest[]` with parsed arguments.
- Streaming: SSE parsing in `OpenAICompatibleBase.stream()`.
- The model id is overridable with `GROQ_PRIMARY_MODEL` — a vendor rename needs
  no code change and no APK rebuild.

## Connection to the real execution path

`ProviderRegistry.generateOnline()` calls `tryGateway()` first, which calls
`gateway.generate()`. `ProviderRegistry.streamOnline()` (new) calls
`gateway.stream()`. The chat SSE handler in `server.ts` now uses `streamOnline()`
— **previously it called `gemini.generateStream()` directly, bypassing the
gateway entirely**, so GPT-OSS 120B was never used for streamed chat. That defect
is fixed in commit `6774bc9`.

## Free-tier enforcement

`FREE_POLICY.groq`: 1,000 req/day, 30 req/min, 200,000 tok/day, 8,000 tok/min.
`QuotaLedger` refuses the next request once any window is spent; a 429 calls
`quota.exhaust('groq')`. No billing is enabled and no paid tier is reachable.

## Live verification status

**Not yet verified with a real request.** No `GROQ_API_KEY` exists in Vercel
production, GitHub Actions secrets, or this sandbox. The adapter, routing,
quota and failover are proven by 24 automated tests with fake adapters; the
first real inference requires the owner to add `GROQ_API_KEY` to Vercel
(Production + Preview). Key page: https://console.groq.com/keys
