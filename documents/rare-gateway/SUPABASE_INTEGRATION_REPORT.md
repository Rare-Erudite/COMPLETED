# SUPABASE_INTEGRATION_REPORT

## Project

- URL: `https://moxtuqgfhucmnblxensw.supabase.co`
- Region: `eu-north-1` (pooler host `aws-0-eu-north-1.pooler.supabase.com`)
- Pooler port: `6543` (transaction mode — correct for serverless)

## Wiring

`DATABASE_URL` in Vercel (Production + Preview) holds the pooler connection
string. The backend's `PostgresStorage` reads it and opens a `pg` pool. No
credential is hard-coded; the connection string lives only in Vercel env.

## Verified live

Connected from the sandbox with the supplied pooler string and queried
`information_schema.tables`:

- Connection: **succeeded** (TLS, `rejectUnauthorized: false` for the pooler).
- Public schema: present and populated.
- `rare_schema_migrations`: present, so the migration runner has been applied.

## Migrations

`database/migrations/` is applied by the backend's migration runner on boot
(idempotent, tracked in `rare_schema_migrations`). The preview deployment boots
against the same database, so the schema is shared between preview and
production — which is why the preview was used only for read-only verification
and a single chat probe, not for destructive testing.

## Notes

- The publishable key (`sb_publishable_…`) is a client-side key and is not used
  by the backend; the backend uses the pooler connection string.
- The secret key (`sb_secret_…`) was not needed for this work and was not
  written anywhere.
- No provider API key is stored in any Supabase table.
