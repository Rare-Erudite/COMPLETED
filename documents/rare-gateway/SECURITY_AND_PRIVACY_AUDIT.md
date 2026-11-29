# SECURITY_AND_PRIVACY_AUDIT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## Implemented
- **Server-side keys only.** All provider credentials are read from `process.env`
  inside adapters; they are never sent to the frontend or the APK.
- **Secret redaction.** `gateway/audit.ts` `redact()` strips key-shaped strings
  from any error before it is stored (tested).
- **No secrets in responses.** Status/health endpoints return env var *names*,
  never values.
- **Zero-cost enforcement** is in backend code (`quota.ts`), not the UI.
- **Session + CSRF** on all gateway endpoints (existing middleware).
- **Developer gate** on `POST /api/v1/gateway/select`.

## Verified
- Redaction test passes (Groq- and OpenAI-shaped keys removed).
- Gateway endpoints require a valid session (401 without one).
- Paid providers are refused at the gateway, not merely hidden in the UI.

## Not changed
- Tool permission checks, prompt-injection defences and tenant isolation are
  pre-existing and were not modified by this change.
