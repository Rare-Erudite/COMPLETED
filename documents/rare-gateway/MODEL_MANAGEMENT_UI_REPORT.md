# MODEL_MANAGEMENT_UI_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Surface
`src/components/ProviderHubView.tsx` now renders a **Central Model Gateway**
section fed by the real backend (`GET /api/v1/gateway/status`), alongside the
existing provider cards.

## What it shows per provider
- Display name and truthful state badge (colour-coded for all eight states).
- Plain-language detail (e.g. "Requires GROQ_API_KEY.").
- Model count, quota used/limit/unit/window, last successful inference time.
- The currently selected model.

## Backend endpoints
| Endpoint | Purpose |
|---|---|
| `GET /api/v1/gateway/status` | Per-provider truthful state, quota, recent audit. |
| `GET /api/v1/gateway/models` | Full catalogue with `eligible` flag. |
| `GET /api/v1/gateway/health` | Live reachability probe per provider. |
| `POST /api/v1/gateway/select` | Developer-only model selection; refuses paid models. |

## Truthfulness
The UI never shows "connected" from configuration alone — it renders the state
the gateway computed from real credentials and real request outcomes.
