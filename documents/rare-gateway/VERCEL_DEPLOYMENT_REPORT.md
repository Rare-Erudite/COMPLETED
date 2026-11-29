# VERCEL_DEPLOYMENT_REPORT

## Project

- Project: `rareproject` (`prj_362nUbmvvjkLYEuGKTuV8agADQzF`)
- Team: `team_6EF6Dxce6xr00Gc64dDPMHA0`
- Production domain: `rareproject-pmtuflq0q-mypremierai-2827.vercel.app`
- Git: `Rare-Erudite/COMPLETED`, default branch `main`

## What was deployed

The branch `feat/central-model-gateway` was deployed as a **preview** — not
production. Production settings were not changed and `main` was not merged.

| Deployment | Commit | Target | Result |
|---|---|---|---|
| `dpl_9YfBJTzonnakocJjKNJ52KkxuAVR` | `6774bc9` | preview | READY |
| `dpl_DhQQEPcNVGymFJnxSHuTVxmxoetj` | `a006105` | preview | see below |

## Live verification on the preview

`GET /api/v1/gateway/status` returned 12 providers with truthful states:

```
groq            requires_credentials   models=4  free=True
cerebras        requires_credentials   models=2  free=True
cloudflare      requires_credentials   models=2  free=True
sambanova       requires_credentials   models=2  free=True
nvidia          requires_credentials   models=2  free=True
openrouter      requires_credentials   models=3  free=True
huggingface     connected_untested     models=2  free=True
ollama-cloud    requires_credentials   models=2  free=True
gemini          connected_untested     models=7  free=True
anthropic       paid_blocked           models=1  free=False
openai          paid_blocked           models=1  free=False
local           connected_untested     models=1  free=True
```

`GET /api/v1/gateway/health` confirmed `gemini` and `huggingface` credentials
are accepted by their models endpoints.

`POST /api/v1/chat` with a guest session returned a real model answer, proving
the end-to-end path works in the deployed runtime.

## Defects found by deploying (and fixed)

1. **Retired Gemini model ids.** `gemini-2.5-flash` and `-flash-lite` return
   404 "no longer available to new users". Fixed in `a006105`: current free
   models declared newest-first, plus `/models` discovery on a 404.
2. **Misleading 402.** Hugging Face returned 402 (no credit) but was reported as
   "refused by policy". Fixed: 402 is now reported as an account credit
   limitation.

## Not done (deliberately)

- No merge to `main`.
- No change to production environment variables or domains.
- No promotion of the preview to production.
