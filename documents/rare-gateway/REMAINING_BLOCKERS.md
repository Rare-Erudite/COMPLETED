# REMAINING_BLOCKERS

Updated after the mandate implementation and live verification (final build `70dfb6d`).

## Closed in this run

| # | Blocker | How it closed | Evidence |
|---|---|---|---|
| 1 | Egress block on `generativelanguage.googleapis.com` / `api.openai.com` | Environmental; both now answer with real auth responses | provider health probes |
| 2 | Double local-model invocation | Local bridge delegates into `generateLocalOnly`; gateway skipped when no remote provider is configured | test suite |
| 3 | Gateway routes unreachable before sign-in | `status`/`models`/`health` moved to the public set; `select`/`test` stay gated | `getapi → 200` before session; `select → 401` |
| 4 | **Streamed chat bypassed the gateway** | `server.ts` now calls `ProviderRegistry.streamOnline()` → `gateway.stream()` | audit shows gateway attempts on every chat |
| 5 | **Keep-alive socket race** | `keepAliveTimeout` 65 s, `headersTimeout` 66 s | full suite green (was failing mid-run) |
| 6 | **Server OOM-killed mid-suite** | Server heap capped at 384 MB in the harness | exit 137 gone |
| 7 | **30 s wasted per request on a dead model id** | attempt timeout 10 s, 3 attempts, curated list ordered by what answers | 30.8 s → 1.0 s / 1.4 s |
| 8 | Stale curated Gemini list | `discoverModels()` runs once per process from live `/models` | retired `gemini-2.5-flash` dropped |
| 9 | Only 8 providers | 12 providers, 22 free-eligible models | catalogue test |
| 10 | Model selection lost on restart | persisted in `appSettings`, restored at boot | code + tests |
| 11 | No way to prove a provider works | `POST /api/v1/gateway/test` | endpoint live |

## Still blocked — needs the owner

| # | Blocker | What is needed |
|---|---|---|
| 1 | **No key for the primary model.** Groq, and with it GPT-OSS 120B (`openai/gpt-oss-120b`) and Qwen 3.8 27B, cannot run. | Add `GROQ_API_KEY` to the Vercel project environment (Production + Preview), then redeploy. No code change, no APK rebuild. https://console.groq.com/keys |
| 2 | **No free allowance on Hugging Face.** The token is valid but the account returns 402 for every declared model. | Add credit to the HF account, or ignore it — the adapter reports the truth and routing skips it. |
| 3 | **Cerebras, Cloudflare, SambaNova, NVIDIA, OpenRouter, Ollama Cloud unverified live.** | Add the respective key. See `CREDENTIAL_INVENTORY.md`. |
| 4 | **Production runs the old code.** The mandate forbade merging to `main`. | Decide whether to merge `feat/central-model-gateway` and publish. |
| 5 | **No Android device.** | Physical-device testing; nothing in this environment can substitute. |
| 6 | **Vision / tools / JSON mode not exercised against a live model.** | A key that serves a vision+tool model, then a live call. Request shapes are built and unit-tested. |

## Known limitation, honestly stated

The deployed Gemini free tier is **unstable about which model ids actually serve**.
Within a single session `gemini-3.6-flash` answered in 0.4–1.3 s while
`gemini-3.8-flash` was advertised by `/models` but hung. The gateway now handles
this correctly (10 s cap, then fail over) and the curated order reflects the last
measurement — but if Google changes availability again, some requests will still
pay one 10 s attempt before failing over. Supplying any second provider key
removes that exposure entirely.
