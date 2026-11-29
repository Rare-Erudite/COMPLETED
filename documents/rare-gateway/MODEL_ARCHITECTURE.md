# MODEL_ARCHITECTURE

**Branch:** `feat/central-model-gateway`
**Commits:** `74c98bf` (gateway core), `9ba961d` (docs), `6774bc9` (multi-provider + routing + UI)
**Base:** `1c56c6e` (origin/main)

## The shape

```
Android app / web client
        │  (HTTPS, session-authenticated)
        ▼
RARE backend (server.ts, Express)
        │
        ▼
ProviderRegistry.generateOnline() / streamOnline()
        │
        ▼
ModelGateway  ──►  router.planRoute()  ──►  ordered free-only chain
        │
        ├─► GroqAdapter          (GPT-OSS 120B primary, Qwen 3.8 27B)
        ├─► CerebrasAdapter
        ├─► CloudflareAdapter    (Workers AI, neuron budget)
        ├─► SambaNovaAdapter
        ├─► NvidiaAdapter        (NIM)
        ├─► OpenRouterAdapter    (:free variants only)
        ├─► HuggingFaceAdapter
        ├─► OllamaCloudAdapter
        ├─► GeminiAdapter
        ├─► AnthropicAdapter     (paid_blocked)
        ├─► OpenAIAdapter        (paid_blocked)
        └─► LocalAdapter         (delegates to ONNX / Ollama / llama.cpp)
```

## Invariants enforced in code

1. **One path.** Every model call — chat, streaming chat, assistant, research,
   builder, tools — goes through `ModelGateway`. The frontend and the APK never
   call a provider directly and never hold a provider key.
2. **Free only.** `FREE_POLICY` marks a provider paid-only; the router filters
   it out and the gateway refuses it a second time even when explicitly
   requested (`PaidModelRefusedError`). There is no code path that can reach a
   paid model.
3. **Truthful state.** `ConnectionState` has eight values and each means exactly
   what it says. A provider is `connected_tested` only after a real request
   succeeded in this process.
4. **Bounded failover.** At most `maxAttempts` (default 4) providers are tried
   per request; a 429 burns the window, an auth failure is remembered, a
   timeout/unreachable marks the provider unhealthy.
5. **No silent downgrade.** The response carries the model that actually
   answered, and the chat stream emits a `model` event so the UI can show it.

## Files

| File | Role |
|---|---|
| `src/server/gateway/types.ts` | Shared shapes, `ProviderAdapter` interface, typed errors |
| `src/server/gateway/quota.ts` | `FREE_POLICY` + multi-window `QuotaLedger` |
| `src/server/gateway/router.ts` | Pure routing: capability, health, latency, priority |
| `src/server/gateway/ModelGateway.ts` | Catalogue, failover, streaming, status, health, test |
| `src/server/gateway/audit.ts` | Bounded audit ring buffer + secret redaction |
| `src/server/gateway/adapters/*.ts` | One file per vendor |
| `src/server/providers/ProviderRegistry.ts` | Wires the gateway into the app; local delegate |
| `src/components/ProviderHubView.tsx` | Model-management UI |
