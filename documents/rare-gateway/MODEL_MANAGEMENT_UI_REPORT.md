# MODEL_MANAGEMENT_UI_REPORT

**File:** `src/components/ProviderHubView.tsx` (rebuilt in commit `6774bc9`)

## What it is

A real, backend-connected model-management surface — not a static mock. Every
value is read from the live gateway; nothing is fabricated.

## Sections

1. **Primary intelligence** — the model that answers chat, the Assistant,
   research and tool calls. Shows provider, model, truthful status, last
   success, context window, capabilities, free quota used today and average
   latency.
2. **Providers** — one card per provider with its `ConnectionState` badge, model
   count, free/paid, quota (`used/limit today`, `used/limit per min`), average
   latency, the exact env var it needs when unconfigured, a **Select** button
   and a **Test** button that sends one real request and shows the result.
3. **Remote model catalogue** — every model with vendor id, provider, licence
   (open-weight + SPDX label, or proprietary), context, capabilities and
   free/paid access.
4. **Recent requests** — the gateway audit: request id, which model answered,
   latency, outcome.
5. **Local runtimes** — ONNX / Ollama / llama.cpp availability.

## Honesty rules the UI follows

- A provider with no credential shows **"Needs credentials"** and the exact env
  var — never a fake "connected".
- A provider that has never answered shows **"Connected · untested"**, not
  "connected".
- A paid provider shows **"Paid · blocked"** and its Select button is disabled.
- The Test button is disabled for unconfigured and paid providers, so it cannot
  be used to spend money.
- Errors from the backend are surfaced verbatim in a red banner.

## Backend endpoints it uses

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/v1/gateway/status` | public (read-only) | providers, quota, recent |
| `GET /api/v1/gateway/models` | public (read-only) | catalogue |
| `GET /api/v1/gateway/health` | public (read-only) | live probe |
| `GET /api/v1/gateway/audit` | session | recent attempts |
| `POST /api/v1/gateway/select` | session | persist selection |
| `POST /api/v1/gateway/test` | developer | one real request |

`status`/`models`/`health` are public so the screen renders truthfully before
sign-in; `select` and `test` stay gated. A test asserts this split.
