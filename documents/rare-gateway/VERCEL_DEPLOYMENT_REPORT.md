# VERCEL_DEPLOYMENT_REPORT

## What was deployed

| Field | Value |
|---|---|
| Project | `rareproject` (`prj_362nUbmvvjkLYEuGKTuV8agADQzF`) |
| Team | `team_6EF6Dxce6xr00Gc64dDPMHA0` |
| Branch | `feat/central-model-gateway` |
| Final SHA | `70dfb6d` (+ docs `0e150dd`) |
| Target | **preview** |
| Preview URL | https://rareproject-5gs9fmoo5-mypremierai-2827.vercel.app |

## Did production change?

**No.** `main` is still at `1c56c6e4db6befe063fd5b9a3f70d89fc9bb1899`, exactly
as it was before this run. Every deployment in this run was created with
`gitSource.ref = feat/central-model-gateway`, i.e. a preview build. No production
environment variable was added, edited or deleted, and no setting was changed.

Production still serves the older code, so the live gateway endpoints behave as
they did before this run.

## Preview builds

| SHA | Result | Purpose |
|---|---|---|
| `6774bc9` | READY | First multi-provider build; real inference proved |
| `34f5850` | READY | Keep-alive + cooldown |
| `db59240` | READY | Boot discovery + reports |
| `aabd275` | READY | Gemini list reordered |
| `70dfb6d` | **READY** | 10 s attempt timeout — final verified build |

## Live verification on `70dfb6d`

```
GET  /api/v1/gateway/status                   → 12 providers, truthful states
POST /api/user/guest-session                  → 200 + rare_session / rare_csrf
POST /api/v1/chat  "Reply with exactly: RUN1" → reply "RUN1", gemini:gemini-3.6-flash, 3.07s
POST /api/v1/chat  "Reply with exactly: RUN2" → reply "RUN2", gemini:gemini-3.6-flash, 2.56s
GET  /api/v1/gateway/audit                    → 1040ms / 1439ms, attempts recorded
```

## What could not be verified

- **Publishing to production** — deliberately not done; the mandate said do not
  merge to `main` and do not change production settings.
- **A production environment variable for a new provider** — no provider key was
  supplied. When one is, it must be added to the Vercel project environment and
  a new deployment created; adding it to GitHub Actions would not reach the
  runtime.
