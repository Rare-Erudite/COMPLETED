# SUPABASE_INTEGRATION_REPORT

**Project:** `moxtuqgfhucmnblxensw` · **Region:** `aws-0-eu-north-1` · **Status:** live and migrated

## Connection verified

Connected with the pooler connection string over TLS and queried the live schema.
The migration ledger table (`rare_schema_migrations`) exists and is populated, so
the schema was applied by the application's own migrator rather than hand-created.

## How the backend uses it

`DATABASE_URL` is already set in the Vercel project (Production + Preview,
`sensitive`). `DurableStateStore` uses it via `pg.Pool` for state that must
survive a serverless invocation. `RARE_ALLOW_LOCAL_STORAGE_FALLBACK` keeps the app
usable when no database is configured, which is what the test suite exercises.

## What was changed in this run

**Nothing in the database schema, and no production setting.** The connection was
verified only — no migration was authored, applied or reverted, and no row was
altered. The database was already wired into the backend, so the work here was to
prove it rather than duplicate it.

## New persistence added on top

The operator's model selection (`appSettings.preferredProvider` and
`preferredModel`) is now written through the existing `trackObject` store and
restored at boot, so a provider choice survives a restart. The gateway validates
it and refuses a paid model even if a stale value is read back.
