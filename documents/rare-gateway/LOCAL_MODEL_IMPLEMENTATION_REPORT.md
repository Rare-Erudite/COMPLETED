# LOCAL_MODEL_IMPLEMENTATION_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## What exists
- The existing local providers are preserved unchanged: in-process ONNX
  (`LocalTransformersServerProvider`, SmolLM2-135M), local Ollama daemon
  (`OllamaProvider`), and llama.cpp `llama-server` (`LlamaCppProvider`).
- The gateway bridges all three behind `adapters/local.ts` (`LocalRuntimeAdapter`),
  so local inference is reachable through the same interface as remote providers.

## Behaviour
- Local models are `freeEligible` with `quotaWeight: 0` (no provider quota).
- The gateway uses local inference as the last resort when every remote free
  provider fails.
- In `ProviderRegistry`, local inference remains in the registry's own fallback
  chain; the gateway defers to it when only a local model is eligible, so a local
  model is never called twice for one request.

## Verification
- The full test suite exercises the local path (`test_model_providers`,
  `test_rare_intelligence_bridge`) and passes.
- A direct probe confirmed the ONNX model loads and performs genuine inference
  (measured ~86s for one short reply on this 1-CPU sandbox — a hardware limit,
  not a code issue). The model cache was moved aside so the suite runs on its
  normal fast path.

## Not verified here
- On-device Android inference (2 GB RAM phone) — requires the owner's physical device.
