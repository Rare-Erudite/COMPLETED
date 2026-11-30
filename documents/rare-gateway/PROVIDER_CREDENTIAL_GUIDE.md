# PROVIDER_CREDENTIAL_GUIDE

How to add a provider credential **without** pasting it into a chat message.

## The rule

Never send a key in a conversation, a commit, a report or a log. Add it to the
Vercel project environment, which is the store the production runtime reads.

## Steps (Vercel dashboard)

1. Open the project → **Settings** → **Environment Variables**.
2. Add the variable name exactly as listed below.
3. Select **Production** and **Preview**.
4. Paste the value, save.
5. Redeploy (or wait for the next deployment) — environment changes only reach a
   running function on a new deployment.

## Steps (Vercel CLI, if preferred)

```bash
vercel env add GROQ_API_KEY production
vercel env add GROQ_API_KEY preview
```

The CLI prompts for the value on stdin, so it never appears in shell history.

## Variable names

| Provider | Variable(s) |
|---|---|
| Groq | `GROQ_API_KEY` |
| Cerebras | `CEREBRAS_API_KEY` |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| SambaNova | `SAMBANOVA_API_KEY` |
| NVIDIA NIM | `NVIDIA_API_KEY` |
| OpenRouter | `OPENROUTER_API_KEY` |
| Hugging Face | `HF_TOKEN` |
| Ollama Cloud | `OLLAMA_API_KEY` |
| Google Gemini | `GEMINI_API_KEY` |

## After adding

No code change and no APK rebuild is needed. The next request re-reads the
environment, the provider moves from `requires_credentials` to
`connected_untested`, and the first successful call moves it to
`connected_tested`. Confirm on the Model Management screen, or:

```bash
curl https://<deployment>/api/v1/gateway/status
```

## Model-id overrides

If a vendor renames a model, set the override instead of editing code:

`GROQ_PRIMARY_MODEL`, `GROQ_QWEN_MODEL`, `OPENAI_MODEL`, plus the `*_BASE_URL`
overrides for a self-hosted or regional endpoint.

## What not to do

- Do not put a key in `NEXT_PUBLIC_*` or any client-visible variable.
- Do not put a key in the APK, the web bundle, or a database row.
- Do not add a paid provider expecting it to work — Anthropic and OpenAI are
  refused by policy regardless of whether a key is present.
