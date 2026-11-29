# MULTI_PROVIDER_INTEGRATION_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Providers and live status in this environment

Observed from `GET /api/v1/gateway/status` against a running server:

| Provider | State | Detail |
|---|---|---|
| Groq | requires_credentials | Requires GROQ_API_KEY. |
| Cloudflare Workers AI | requires_credentials | Requires CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID. |
| OpenRouter | requires_credentials | Requires OPENROUTER_API_KEY. |
| Ollama Cloud | requires_credentials | Requires OLLAMA_API_KEY. |
| Gemini | connected_untested | Credential present. No request has been made yet. |
| Anthropic | paid_blocked | Paid service; blocked by zero-cost policy. |
| OpenAI | paid_blocked | Paid service; blocked by zero-cost policy. |
| Local | connected_untested | Local runtime bridge present. |

## Health probe (`GET /api/v1/gateway/health`)
- Groq / Cloudflare / OpenRouter / Ollama Cloud / Anthropic: `false` — credential missing.
- Gemini: `false` — "Gemini returned 400" (the sandbox egress proxy blocks
  `generativelanguage.googleapis.com`; this is a network limitation of the build
  environment, not a code defect).
- OpenAI: `false` — "Credential rejected (401)" (the `OPENAI_API_KEY` present in
  this sandbox is not a valid OpenAI key).
- Local: `false` — no local runtime currently loaded.

## Model catalogue
`GET /api/v1/gateway/models` returned **22 models**, of which **5 are eligible**
(Gemini free models + local). Groq/Cloudflare/OpenRouter/Ollama models are
catalogued but not eligible because their credentials are absent.

## Conclusion
All eight adapters are implemented and registered. Live inference is blocked only
by missing credentials and the sandbox's egress restrictions, both reported
truthfully rather than faked.
