# Aurora DSQL migrations

Deployed environments run on Aurora DSQL; local development and CI run on
PostgreSQL. The two need different SQL for the same schema change, so there
are two migration folders:

| Folder | Database | Applied by |
|---|---|---|
| `prisma/migrations/` | PostgreSQL | `prisma migrate deploy` |
| `prisma/dsql-migrations/` | Aurora DSQL | `npm run dsql:migrate -- deploy` |

DSQL differs in ways that matter for migrations: one DDL statement per
transaction, indexes built in the background (`CREATE INDEX ASYNC`), no
enum types, array columns or `ALTER COLUMN ... TYPE`, and foreign keys
added later must be `NOT VALID`.

## Rules

- `20261126_baseline` creates the whole schema up to and including the
  PostgreSQL migration named in `baseline.json`. A new DSQL database starts
  from it.
- Every PostgreSQL migration after that needs a DSQL migration **with the
  same folder name**. `npm run dsql:migrate -- check` (run in CI) fails if
  one is missing or if any DSQL migration breaks a DSQL rule.
- Never edit a DSQL migration once it has been applied anywhere: the runner
  stores a checksum and refuses a changed file.

## Writing one

```bash
# Start from the PostgreSQL migration and let the DSQL linter rewrite it:
npx aurora-dsql-prisma transform prisma/migrations/<name>/migration.sql \
  -o prisma/dsql-migrations/<name>/migration.sql
```

Then read the result. The linter splits multi-statement transactions,
which loses their all-or-nothing guarantee, so order the statements so a
half-applied migration is still safe. Changes DSQL cannot do in place (a
column type change, for example) need an add-column, backfill, swap plan.

## Applying

The runner connects with the standard `PG*` variables. With no
`PGPASSWORD` it signs a short-lived IAM token itself. It records progress
per statement in the `_dsql_migrations` table, so a failed run resumes
where it stopped.

```bash
PGHOST=<cluster>.dsql.ap-south-1.on.aws PGUSER=admin PGDATABASE=postgres \
  npm run dsql:migrate -- deploy
npm run dsql:migrate -- status
```
