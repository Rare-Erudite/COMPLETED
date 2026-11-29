# REMAINING_BLOCKERS

Branch: `feat/central-model-gateway` · Commit: `74c98bf` · Updated: 2026-11-29

## Closed since the previous run

| Blocker | Status | Evidence |
|---|---|---|
| Sandbox egress block on `generativelanguage.googleapis.com` / `api.openai.com` | **Closed** | Both hosts now answer with real auth responses (`403` / `401`), not the proxy's `502 "could not reach upstream host"`. The block was environmental, not a code defect. |
| Gateway code lost with the previous sandbox | **Closed** | Rebuilt from the documented spec and committed on `feat/central-model-gateway` (`74c98bf`, 21 files, 2,455 insertions). |
| Double local-model invocation | **Closed** | The gateway's local bridge now delegates into `ProviderRegistry.generateLocalOnly`, and the gateway is skipped entirely when no remote provider is configured. `test_model_providers` passes. |
| Gateway routes unreachable before sign-in | **Closed** | `status` / `models` / `health` are read-only and now sit with the other public provider-status routes. `select` stays developer-gated (verified: `401` without a session). |

## Still awaiting owner credentials

These are the only things standing between the gateway and live inference. Supplying
any one of them makes that provider eligible on the next request — no code change,
no APK rebuild.

| Provider | Env var(s) to supply | Verified state |
|---|---|---|
| Groq (primary) | `GROQ_API_KEY` | `requires_credentials` |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | `requires_credentials` |
| OpenRouter | `OPENROUTER_API_KEY` | `requires_credentials` |
| Ollama Cloud | `OLLAMA_API_KEY` | `requires_credentials` |
| Google Gemini | `GEMINI_API_KEY` | `requires_credentials` |

Live inference against any of these has **not** been run, because no valid key is
present in this environment. The gateway logic itself is covered by 15 automated
checks that use fake adapters, so routing, failover, quota and the paid-model
refusal are proven without a credential.

## Paid providers — refused by policy, not blocked

`anthropic` and `openai` are implemented and report `paid_blocked`. Every model
they declare has `freeEligible: false`, so the router never returns one and the
gateway refuses it even when explicitly requested. This is intentional and is
enforced in code, not configuration.

## Requires the owner's physical device

- APK install and run on the Infinix Smart 8 (Android 13).
- Voice, wake word, overlay, background, notifications, on-device local inference.

## Deliberately not done (per mandate)

- No new APK/AAB generated.
- No signing identity changed.
- No production release published.
- No branch pushed to a remote (no remote credential in this environment).
