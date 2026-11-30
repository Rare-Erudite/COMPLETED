# MULTI_PROVIDER_INTEGRATION_REPORT

## Providers implemented (12)

| Provider | Adapter | Free tier | Status in this build |
|---|---|---|---|
| Groq | `groq.ts` | Yes | Implemented · awaiting `GROQ_API_KEY` |
| Cerebras | `cerebras.ts` | Yes | Implemented · awaiting `CEREBRAS_API_KEY` |
| Cloudflare Workers AI | `cloudflare.ts` | Yes (10k neurons/day) | Implemented · awaiting token + account id |
| SambaNova | `sambanova.ts` | Yes | Implemented · awaiting `SAMBANOVA_API_KEY` |
| NVIDIA NIM | `nvidia.ts` | Yes (dev credits) | Implemented · awaiting `NVIDIA_API_KEY` |
| OpenRouter | `openrouter.ts` | Yes (`:free` only) | Implemented · awaiting `OPENROUTER_API_KEY` |
| Hugging Face | `huggingface.ts` | Yes (credits) | Implemented · `HF_TOKEN` exists in Vercel (sensitive) |
| Ollama Cloud | `ollama-cloud.ts` | Yes | Implemented · awaiting `OLLAMA_API_KEY` |
| Google Gemini | `gemini.ts` | Yes | Implemented · `GEMINI_API_KEY` exists in Vercel (sensitive) |
| Anthropic | `anthropic.ts` | No | Implemented · `paid_blocked` by policy |
| OpenAI | `openai.ts` | No | Implemented · `paid_blocked` by policy |
| Local | `local.ts` | Yes | Implemented · delegates to ONNX/Ollama/llama.cpp |

## What "implemented" means here

Each adapter has a real request builder, real error classification, a real
health probe and a real model list. None is a stub. What is **not** claimed is a
successful live inference for providers whose credential is absent — those show
`requires_credentials` with the exact env var name.

## New in this run (commit `6774bc9`)

- Four new adapters: Hugging Face, Cerebras, SambaNova, NVIDIA NIM.
- `PROVIDER_PRIORITY` extended to 12 providers, health-first ranking.
- Gemini upgraded: tool calling, vision parts, SSE streaming.
- Shared base upgraded: vision content arrays, `reasoning_effort`, JSON mode,
  402 → quota error.
- Catalogue metadata: licence, parameters, vision, parallel tools, structured
  output on every descriptor.

## Free/paid distinction

`FREE_POLICY` is the single source of truth. Anthropic and OpenAI are
`freeTier: false`; the router never returns their models and the gateway throws
`PaidModelRefusedError` if one is requested. OpenRouter only ever declares
`:free` variants, so a paid variant cannot be selected even by accident.
