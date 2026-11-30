# SECURITY_AND_SECRET_HANDLING_REPORT

## Where credentials live

| Store | Contents | Readable by |
|---|---|---|
| Vercel project env (Production + Preview) | `GEMINI_API_KEY`, `HF_TOKEN`, `DATABASE_URL`, `RARE_ALLOWED_ORIGINS` | Vercel runtime only |
| GitHub Actions secrets | none for inference | Actions runners only |
| Supabase | database only, no provider keys | backend via `DATABASE_URL` |

`GEMINI_API_KEY` and `HF_TOKEN` are stored as **sensitive** Vercel variables:
the Vercel API returns them encrypted even with `decrypt=true`, so their values
cannot be read back out. They were verified by deploying and probing the live
gateway, not by reading them.

## Rules enforced

1. **Never in the APK.** The Android client holds no provider key. It talks to
   the RARE backend, which holds the key server-side.
2. **Never in frontend code.** No `VITE_*`/`EXPO_PUBLIC_*` provider key exists.
3. **Never in the database.** No provider key is written to any table.
4. **Never in logs.** `audit.ts` runs `redactSecrets()` over every recorded
   error, stripping `sk-…`, `gsk_…`, `AIza…`, `hf_…`, `Bearer …` and long
   hex/base64 runs before an entry is stored.
5. **Never in reports or chat.** This report names env vars, never values.
6. **Never asked for in chat.** The owner is given the Vercel dashboard path and
   the provider's key page, not asked to paste a secret.

## Credentials supplied for this task

The Vercel, Supabase and GitHub tokens supplied by the owner were used only for
this task, in-memory, in shell commands. They were **not** written to any file,
commit, report, log, test fixture or the APK. The GitHub token was used in a
one-shot `git push` URL and is not stored in `.git/config` (the remote remains
the plain HTTPS URL).

## Zero-cost policy

`FREE_POLICY` is the single source of truth. Anthropic and OpenAI are
`freeTier: false`; the router never returns their models and the gateway throws
`PaidModelRefusedError` if one is requested. No billing was activated, no credit
was purchased, and no paid inference was enabled.

## Residual risk

- A provider key in Vercel env is visible to anyone with project access. Rotate
  it if a collaborator leaves.
- The in-memory quota ledger resets on restart, so a cold start can spend up to
  one extra window. The vendor's own meter remains authoritative.
