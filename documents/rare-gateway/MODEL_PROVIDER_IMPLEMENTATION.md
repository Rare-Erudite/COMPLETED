# MODEL_PROVIDER_IMPLEMENTATION

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Adapters implemented

| Provider | File | Wire format | Free tier | Env var(s) |
|---|---|---|---|---|
| Groq | `adapters/groq.ts` | OpenAI-compatible | Yes | `GROQ_API_KEY` |
| Cloudflare Workers AI | `adapters/cloudflare.ts` | Workers AI `/ai/run` | 10k Neurons/day | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| OpenRouter | `adapters/openrouter.ts` | OpenAI-compatible | `:free` variants, 50 req/day | `OPENROUTER_API_KEY` |
| Ollama Cloud | `adapters/ollama-cloud.ts` | OpenAI-compatible | Free plan | `OLLAMA_API_KEY` |
| Google Gemini | `adapters/gemini.ts` | REST `generateContent` | Free tier (data-use caveat) | `GEMINI_API_KEY` |
| Anthropic Claude | `adapters/anthropic.ts` | Messages API | **Paid only** | `ANTHROPIC_API_KEY` |
| OpenAI | `adapters/openai.ts` | OpenAI-compatible | **Paid only** | `OPENAI_API_KEY` |
| Local | `adapters/local.ts` | Bridges ONNX / Ollama / llama.cpp | Free (host) | — |

## Shared behaviour
- `openai-compatible-base.ts` implements the `/chat/completions` wire format once
  (messages, tools, streaming SSE, usage, tool-call normalisation, error
  classification) and is reused by Groq, OpenRouter, Ollama Cloud and OpenAI.
- Every adapter implements `isConfigured()` (credential present and not a
  placeholder), `listModels()`, `complete()`, optional `stream()`, `healthCheck()`.
- `discoverModels()` is implemented for Groq, OpenRouter, Ollama Cloud and OpenAI
  (live `GET /models`), returning only models the account can actually reach.

## Truthful status
`ModelGateway.status()` maps each provider to one of: `connected_tested`,
`connected_untested`, `configured_unavailable`, `requires_credentials`,
`quota_exhausted`, `auth_failed`, `paid_blocked`, `disconnected`.
