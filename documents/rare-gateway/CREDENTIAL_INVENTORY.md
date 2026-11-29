# CREDENTIAL_INVENTORY

Produced by inspecting Vercel project env, GitHub Actions secrets and Supabase
before asking the owner for anything. Values are never printed — only presence,
length and prefix class.

## What already existed

| Store | Key | Present | Notes |
|---|---|---|---|
| Vercel (Production + Preview) | `GEMINI_API_KEY` | Yes | Sensitive; value not readable via API |
| Vercel (Production + Preview) | `HF_TOKEN` | Yes | Sensitive; value not readable via API |
| Vercel (Production + Preview) | `DATABASE_URL` | Yes | Supabase pooler connection string |
| Vercel (Production + Preview) | `RARE_ALLOWED_ORIGINS` | Yes | CORS allow-list |
| GitHub Actions secrets | — | None | No inference credential |
| Supabase | — | None | Database only |

## Safe verification performed

1. `GET /v9/projects/{id}/env?decrypt=true` — confirmed the keys exist and are
   marked sensitive (values returned encrypted).
2. Deployed the branch to a Vercel **preview** and called
   `GET /api/v1/gateway/status` — the gateway reported `gemini` and
   `huggingface` as `connected_untested`, i.e. the credentials are present in
   the runtime.
3. `GET /api/v1/gateway/health` — both returned `connected_untested` with
   "Credential accepted by the models endpoint", proving the keys are valid
   without exposing them.

## Result

Two provider credentials already existed and are valid. The owner was **not**
asked to recreate them.

## Missing (owner action required)

`GROQ_API_KEY`, `CEREBRAS_API_KEY`, `CLOUDFLARE_API_TOKEN` +
`CLOUDFLARE_ACCOUNT_ID`, `SAMBANOVA_API_KEY`, `NVIDIA_API_KEY`,
`OPENROUTER_API_KEY`, `OLLAMA_API_KEY`. See `PROVIDER_CREDENTIAL_GUIDE.md` for
the official key page and free-tier facts for each.
