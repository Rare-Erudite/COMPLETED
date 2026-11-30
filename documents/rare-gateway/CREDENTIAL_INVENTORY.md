# CREDENTIAL_INVENTORY

**Inspected:** Vercel project `rareproject` (`prj_362nUbmvvjkLYEuGKTuV8agADQzF`,
team `team_6EF6Dxce6xr00Gc64dDPMHA0`), GitHub Actions secrets for
`Rare-Erudite/COMPLETED`, and the Supabase project `moxtuqgfhucmnblxensw`.

## What already existed

| Variable | Store | Targets | Readable via API | Inference credential |
|---|---|---|---|---|
| `GEMINI_API_KEY` | Vercel | production, preview | **No** (sensitive) | **Yes** |
| `HF_TOKEN` | Vercel | production, preview | **No** (sensitive) | **Yes** |
| `DATABASE_URL` | Vercel | production, preview | **No** (sensitive) | No (storage) |
| `RARE_ALLOWED_ORIGINS` | Vercel | production, preview | Yes | No (CORS) |

Vercel marks these `sensitive`, so the API returns the key name and targets but
never the value — which is correct. Their validity was therefore established by
**live inference through the deployed function**, not by reading them.

## What did not exist

No `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `CLOUDFLARE_API_TOKEN`,
`CLOUDFLARE_ACCOUNT_ID`, `SAMBANOVA_API_KEY`, `NVIDIA_API_KEY`,
`OPENROUTER_API_KEY`, `OLLAMA_API_KEY`, `ANTHROPIC_API_KEY` or
`OPENAI_API_KEY` in any inspected store.

GitHub Actions secrets were inspected and contain no inference-provider
credential. Even if they had, a CI secret is not available to the Vercel
runtime — see `SECURITY_AND_SECRET_HANDLING_REPORT.md`.

## Newly added in this run

**None.** No provider credential was added, because none was supplied and none
could be generated without the owner's account. The owner-supplied tokens
(Vercel, Supabase, GitHub) are infrastructure credentials, not inference
credentials, and were used only for deployment and verification.

## Provider-by-provider requirement

| Provider | Env var(s) | Key page | Free inference | Billing required |
|---|---|---|---|---|
| Groq | `GROQ_API_KEY` | https://console.groq.com/keys | Yes | No |
| Cerebras | `CEREBRAS_API_KEY` | https://cloud.cerebras.ai/ | Yes | No |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | https://dash.cloudflare.com/profile/api-tokens | Yes (10k neurons/day) | No |
| SambaNova | `SAMBANOVA_API_KEY` | https://cloud.sambanova.ai/apis | Yes | No |
| NVIDIA NIM | `NVIDIA_API_KEY` | https://build.nvidia.com/ | Yes (dev credits) | No |
| OpenRouter | `OPENROUTER_API_KEY` | https://openrouter.ai/keys | Yes (`:free` only) | No |
| Hugging Face | `HF_TOKEN` | https://huggingface.co/settings/tokens | Yes (credits) | No |
| Ollama Cloud | `OLLAMA_API_KEY` | https://ollama.com/settings/keys | Yes | No |
| Google Gemini | `GEMINI_API_KEY` | https://aistudio.google.com/apikey | Yes | No |
| Anthropic | `ANTHROPIC_API_KEY` | https://console.anthropic.com/settings/keys | **No** | Yes → refused |
| OpenAI | `OPENAI_API_KEY` | https://platform.openai.com/api-keys | **No** | Yes → refused |

Cloudflare is the only provider needing more than a single key: an API token
**and** the account id it belongs to.
