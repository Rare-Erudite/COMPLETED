# PROVIDER_CREDENTIAL_GUIDE

For every provider RARE supports: the official key page, what the credential is,
whether genuine free inference exists, whether billing is required, and the
verifiable free quota.

**How to add a key (never paste it into chat):**
Vercel → project `rareproject` → Settings → Environment Variables → add the
variable for **Production and Preview** → redeploy. The gateway picks it up on
the next request; no code change and no APK rebuild.

---

## Priority providers

### Groq — `GROQ_API_KEY`
- Key page: https://console.groq.com/keys
- Credential: API key only.
- Free inference: **yes**, genuine.
- Billing: **not required**.
- Quota (documented): ~30 req/min, 1,000 req/day, 8k tok/min, 200k tok/day for
  GPT-OSS 120B. Enforced in `FREE_POLICY.groq`.

### Google Gemini — `GEMINI_API_KEY` ✅ already present
- Key page: https://aistudio.google.com/apikey
- Credential: API key only.
- Free inference: **yes**.
- Billing: **not required**.
- Quota: free input/output tokens on Gemini 3.8 Flash, 3.6 Flash, 3.5
  Flash-Lite, 3.1 Flash-Lite, 3 Flash Preview. Per-project limits; daily reset
  at midnight Pacific. Free-tier prompts may be used to improve Google products.
- Note: `gemini-2.5-flash` is retired for new users (404). The adapter now
  declares the current models and self-heals via `/models` discovery.

### Cloudflare Workers AI — `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`
- Key page: https://dash.cloudflare.com/profile/api-tokens
- Credential: API token **and** the account id (both required).
- Free inference: **yes**.
- Billing: **not required** for the free allocation.
- Quota: 10,000 Neurons/day. Enforced in `FREE_POLICY.cloudflare`.

### OpenRouter — `OPENROUTER_API_KEY`
- Key page: https://openrouter.ai/keys
- Credential: API key only.
- Free inference: **yes**, but only `:free` model variants.
- Billing: **not required** for `:free` variants.
- Quota: 50 requests/day without purchased credit. Only `:free` ids are declared,
  so a paid variant cannot be selected.

### Ollama Cloud — `OLLAMA_API_KEY`
- Key page: https://ollama.com/settings/keys
- Credential: API key only.
- Free inference: **yes** (free plan).
- Billing: **not required** for the free plan.
- Quota: limited concurrency and weekly session caps on the free plan.

### Hugging Face — `HF_TOKEN` ✅ already present
- Key page: https://huggingface.co/settings/tokens
- Credential: access token.
- Free inference: **yes**, credit-based via Inference Providers.
- Billing: **not required** for the free credit allowance.
- **Live finding:** the existing token is valid (models endpoint accepts it) but
  inference returned **402 — no credit** for the declared models. That is an
  account credit limitation, not a policy refusal, and is now reported as such.
  Adding credit or choosing a model the account can access would enable it.

### Cerebras — `CEREBRAS_API_KEY`
- Key page: https://cloud.cerebras.ai/
- Credential: API key only.
- Free inference: **yes**.
- Billing: **not required**.
- Quota: ~30 req/min, 1M tokens/day on supported models.

### SambaNova — `SAMBANOVA_API_KEY`
- Key page: https://cloud.sambanova.ai/apis
- Credential: API key only.
- Free inference: **yes**.
- Billing: **not required**.
- Quota: free developer tier with a daily request cap.

### NVIDIA NIM — `NVIDIA_API_KEY`
- Key page: https://build.nvidia.com/
- Credential: API key only.
- Free inference: **yes** (developer credits).
- Billing: **not required** for the free credits.
- Quota: free developer credits; a self-hosted NIM container can be pointed at
  with `NVIDIA_BASE_URL`.

---

## Rejected by the zero-cost policy

### Anthropic — `ANTHROPIC_API_KEY`
- Key page: https://console.anthropic.com/settings/keys
- Free inference: **no**. Billing required. → `paid_blocked`, never called.

### OpenAI — `OPENAI_API_KEY`
- Key page: https://platform.openai.com/api-keys
- Free inference: **no**. Billing required. → `paid_blocked`, never called.
