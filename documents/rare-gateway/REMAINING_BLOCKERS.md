# REMAINING_BLOCKERS

Updated after commit `a006105`.

## Closed in this run

- ✅ Branch `feat/central-model-gateway` pushed to `Rare-Erudite/COMPLETED`.
- ✅ Supabase wired and verified (connection + migrations present).
- ✅ Deployed to Vercel as a preview and verified live.
- ✅ Streamed chat now goes through the gateway (was calling Gemini directly).
- ✅ Retired Gemini model ids self-heal via `/models` discovery.
- ✅ 402 reported truthfully as an account credit limitation.
- ✅ Four new adapters (Hugging Face, Cerebras, SambaNova, NVIDIA NIM).
- ✅ Multi-window quota (per-minute, per-day, tokens, neurons).
- ✅ Health-first routing, latency tie-break, streaming failover.
- ✅ Model selection persists across restarts.
- ✅ Model-management UI rebuilt and backend-connected.

## Still blocked — owner action

1. **Provider credentials.** `GROQ_API_KEY` is the single highest-value one: it
   unlocks the primary GPT-OSS 120B model. Then `CEREBRAS_API_KEY`,
   `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`, `SAMBANOVA_API_KEY`,
   `NVIDIA_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_API_KEY`.
   Add in Vercel → Settings → Environment Variables (Production + Preview).
2. **Hugging Face credit.** The token is valid but the account has no inference
   credit (402). Either add credit or accept that HF stays unavailable.
3. **Physical Android testing.** No device in this environment; the APK was not
   built or signed.
4. **Production promotion.** Deliberately not done — the mandate said do not
   merge to `main` and do not change production settings. Promoting the preview
   is the owner's action.

## Known limitations (not blockers)

- The quota ledger is in-memory per process; a cold start can spend one extra
  window. The vendor's meter remains authoritative.
- Gemini free-tier prompts may be used by Google to improve its products; this
  is surfaced in the provider note.
- `qwen/qwen3.8-27b` availability on the Groq free tier is unverified until a
  key exists.
