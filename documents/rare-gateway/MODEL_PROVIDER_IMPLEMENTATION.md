# MODEL_PROVIDER_IMPLEMENTATION

Every adapter implements `ProviderAdapter` (`src/server/gateway/types.ts`):
`isConfigured()`, `listModels()`, `complete()`, optional `stream()`, `healthCheck()`.

## Adapters

| Provider | File | Wire format | Env vars | Free tier | Billing required |
|---|---|---|---|---|---|
| Groq | `adapters/groq.ts` | OpenAI `/chat/completions` | `GROQ_API_KEY` | Yes | No |
| Cerebras | `adapters/cerebras.ts` | OpenAI-compatible | `CEREBRAS_API_KEY` | Yes | No |
| Cloudflare Workers AI | `adapters/cloudflare.ts` | `/ai/run/<model>` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Yes (10k neurons/day) | No |
| SambaNova | `adapters/sambanova.ts` | OpenAI-compatible | `SAMBANOVA_API_KEY` | Yes | No |
| NVIDIA NIM | `adapters/nvidia.ts` | OpenAI-compatible | `NVIDIA_API_KEY` | Yes (dev credits) | No |
| OpenRouter | `adapters/openrouter.ts` | OpenAI-compatible | `OPENROUTER_API_KEY` | Yes (`:free` only) | No |
| Hugging Face | `adapters/huggingface.ts` | OpenAI-compatible router | `HF_TOKEN` | Yes (credits) | No |
| Ollama Cloud | `adapters/ollama-cloud.ts` | OpenAI-compatible | `OLLAMA_API_KEY` | Yes | No |
| Google Gemini | `adapters/gemini.ts` | `generateContent` / SSE | `GEMINI_API_KEY` | Yes | No |
| Anthropic | `adapters/anthropic.ts` | Messages API | `ANTHROPIC_API_KEY` | **No** | Yes → `paid_blocked` |
| OpenAI | `adapters/openai.ts` | `/chat/completions` | `OPENAI_API_KEY` | **No** | Yes → `paid_blocked` |
| Local | `adapters/local.ts` | delegate | — | Yes | No |

## Shared base

`adapters/openai-compatible-base.ts` holds the request builder, SSE parser,
tool-call normalisation, vision content arrays, `reasoning_effort`, JSON mode and
HTTP→typed-error classification (401/403 → `ProviderAuthError`, 402/429 →
`ProviderQuotaError`). Eight of the twelve adapters are thin subclasses.

## Model catalogue (22 free-eligible models)

Groq: `openai/gpt-oss-120b` (primary, 117B, Apache-2.0, 131k), `qwen/qwen3.8-27b`
(27B, vision, parallel tools), `llama-3.3-70b-versatile`, `llama-3.1-8b-instant`.
Cerebras: `llama-3.3-70b`, `llama3.1-8b`. Cloudflare: Llama 3.3 70B, Qwen 2.5
Coder 32B. SambaNova: Llama 3.3 70B, Llama 3.1 8B. NVIDIA: Llama 3.3 70B, Qwen
2.5 Coder 32B. OpenRouter: Llama 3.3 70B `:free`, Qwen 2.5 72B `:free`, Gemma 3
27B `:free` (vision). Hugging Face: Llama 3.3 70B, Qwen 2.5 72B. Ollama Cloud:
`gpt-oss:120b`, `qwen3:32b`. Gemini: 2.5 Flash, 2.5 Flash Lite. Local: host.

Each descriptor carries `licence`, `licenceName`, `parametersB`, `vision`,
`parallelTools`, `structuredOutput` and `contextWindow` for the catalogue UI.

## Model-id overrides (no rebuild needed)

`GROQ_PRIMARY_MODEL`, `GROQ_QWEN_MODEL`, `GROQ_BASE_URL`, `OPENROUTER_BASE_URL`,
`OLLAMA_CLOUD_BASE_URL`, `HF_BASE_URL`, `CEREBRAS_BASE_URL`,
`SAMBANOVA_BASE_URL`, `NVIDIA_BASE_URL`, `OPENAI_BASE_URL`, `OPENAI_MODEL`.
