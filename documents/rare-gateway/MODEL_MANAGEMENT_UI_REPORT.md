# MODEL_MANAGEMENT_UI_REPORT

**File:** `src/components/ProviderHubView.tsx` (rebuilt in commit `6774bc9`)

## What it is

A real model-management surface wired to the live gateway. Every value on screen
comes from `/api/v1/gateway/status`, `/api/v1/gateway/models` and
`/api/v1/providers/available`. Nothing is hard-coded and nothing is invented.

## Sections

1. **Primary intelligence** — the provider and model that answer chat, the
   Assistant, research and tool calls. Shows provider, model, truthful status,
   last success time, context window, capabilities, free-quota usage and average
   latency.
2. **Providers** — one card per provider with its state badge, model count,
   free/paid, quota (`used/limit today`, `used/limit per min`), average latency,
   the exact env var it needs when unconfigured, and two actions:
   - **Select** — persists the choice through `POST /api/v1/gateway/select`.
     Disabled for `paid_blocked` providers.
   - **Test** — sends one real request through `POST /api/v1/gateway/test` and
     shows the model, latency and reply, or the exact error.
3. **Remote model catalogue** — every model with vendor id, provider, licence
   (open-weight + SPDX label, or proprietary), context window, capabilities and
   free/paid access.
4. **Recent requests** — the last eight audit entries: request id, which model
   answered, outcome and total latency.
5. **Local runtimes** — ONNX / Ollama / llama.cpp availability with the real
   status message.

## Truthfulness rules the UI follows

- A provider with no credential renders `Needs credentials` plus the env var
  name — never a fake "connected".
- `Connected · tested` appears only after a real request succeeded.
- A paid provider renders `Paid · blocked` and its Select button is disabled.
- A failed test shows the provider's own error text, not a generic message.

## Backend endpoints it uses

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/v1/gateway/status` | public | providers, states, quota, recent |
| `GET /api/v1/gateway/models` | public | full model catalogue |
| `GET /api/v1/gateway/health` | public | live reachability probe |
| `GET /api/v1/gateway/audit` | session | recent attempts |
| `POST /api/v1/gateway/select` | session | persist provider/model |
| `POST /api/v1/gateway/test` | developer | one real request |
