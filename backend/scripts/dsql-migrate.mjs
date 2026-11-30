#!/usr/bin/env node
/**
 * Aurora DSQL migration runner (see docs/architecture.md for database details).
 *
 *   node scripts/dsql-migrate.mjs check    # offline: every PostgreSQL migration
 *                                          # has a DSQL twin, and all pass dsql-lint
 *   node scripts/dsql-migrate.mjs status   # what is applied on the target database
 *   node scripts/dsql-migrate.mjs deploy   # apply pending migrations, in name order
 *   node scripts/dsql-migrate.mjs grant-app <role arn>...
 *                                          # let these IAM roles connect as "app",
 *                                          # with read/write on the app's tables
 *
 * DSQL allows one DDL statement per transaction, so a migration file is a
 * list of BEGIN/COMMIT blocks. Each block runs in its own transaction and
 * progress is recorded after every block in "_dsql_migrations", so a failed
 * run resumes at the block that failed. DSQL builds indexes in the
 * background (CREATE INDEX ASYNC returns a job id); the runner waits for
 * each one before the next block. Write conflicts (OC000), schema races
 * (OC001) and serialization failures (40001) are retried.
 *
 * A run killed between a block's COMMIT and its progress update leaves one
 * block applied but unrecorded. On resume the runner first waits for any
 * index build still in flight, then treats an "already exists" error on that
 * first block as "applied by the interrupted run" and moves on.
 *
 * Connection: standard PG* variables. Without PGPASSWORD the runner signs a
 * 15-minute IAM token for PGHOST itself (admin token when PGUSER=admin).
 * Only one deploy may run at a time; the deploy workflow serialises them.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pgMigrationsDir = join(backendDir, "prisma", "migrations");
const dsqlMigrationsDir = join(backendDir, "prisma", "dsql-migrations");
const TRACKING_TABLE = "_dsql_migrations";
const RETRYABLE = new Set(["OC000", "OC001", "40001"]);
// "Already exists" errors: duplicate table/index, object, column, schema.
const ALREADY_EXISTS = new Set(["42P07", "42710", "42701", "42P06"]);
const MAX_ATTEMPTS = 8;
// Network errors worth another try when opening a connection.
const TRANSIENT_NETWORK = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

// Node tries IPv4 and IPv6 in turn, 250 ms each by default. From a CI runner
// far from the cluster, the IPv4 handshake can take longer, Node gives up on
// it, IPv6 is unreachable, and the result is an AggregateError with no
// message. A longer per-attempt window avoids that.
setDefaultAutoSelectFamilyAttemptTimeout(2000);

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function listMigrationDirs(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort();
}

export function splitBlocks(sql) {
  return sql
    .split(/^COMMIT;\s*$/m)
    .map((block) => block.replace(/^\s*BEGIN;\s*/m, "").trim())
    .filter((block) => block.replace(/--.*$/gm, "").trim().length > 0);
}

function loadDsqlMigrations() {
  return listMigrationDirs(dsqlMigrationsDir).map((name) => {
    const sql = readFileSync(join(dsqlMigrationsDir, name, "migration.sql"), "utf8");
    return {
      name,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
      blocks: splitBlocks(sql),
    };
  });
}

// ── check ────────────────────────────────────────────────────────────────

function check() {
  const problems = [];
  const { coversThrough } = JSON.parse(
    readFileSync(join(dsqlMigrationsDir, "baseline.json"), "utf8"),
  );
  const pgMigrations = listMigrationDirs(pgMigrationsDir);
  if (!pgMigrations.includes(coversThrough)) {
    problems.push(`baseline.json names ${coversThrough}, which is not in prisma/migrations`);
  }
  const dsqlNames = new Set(listMigrationDirs(dsqlMigrationsDir));
  for (const name of pgMigrations.filter((pgName) => pgName > coversThrough)) {
    if (!dsqlNames.has(name)) {
      problems.push(`prisma/migrations/${name} has no DSQL twin at prisma/dsql-migrations/${name}`);
    }
  }

  const lintBin = join(backendDir, "..", "node_modules", ".bin", "aurora-dsql-prisma");
  for (const migration of loadDsqlMigrations()) {
    const lint = spawnSync(lintBin, ["lint", join(dsqlMigrationsDir, migration.name, "migration.sql")], {
      encoding: "utf8",
    });
    if (lint.status !== 0) {
      problems.push(`${migration.name} fails dsql-lint:\n${lint.stdout}${lint.stderr}`);
    }
  }

  if (problems.length > 0) {
    console.error(problems.map((problem) => `✗ ${problem}`).join("\n"));
    process.exit(1);
  }
  console.log(`✓ ${dsqlNames.size} DSQL migration(s) lint clean and cover every PostgreSQL migration`);
}

// ── database ─────────────────────────────────────────────────────────────

function errorCodes(error) {
  const nested = error instanceof AggregateError ? error.errors : [];
  return [error.code, ...nested.map((inner) => inner.code)].filter(Boolean);
}

/** One readable line, even for an AggregateError, whose message is empty. */
function describeError(error) {
  const parts = [error.message, ...(error instanceof AggregateError ? error.errors.map((inner) => inner.message) : [])];
  const text = parts.filter(Boolean).join("; ") || error.name || "unknown error";
  const codes = errorCodes(error);
  return codes.length > 0 ? `${text} [${codes.join(", ")}]` : text;
}

async function connect() {
  const { default: pg } = await import("pg");
  const host = process.env.PGHOST?.trim();
  if (!host) {
    throw new Error("PGHOST is required");
  }
  let password = process.env.PGPASSWORD;
  if (!password) {
    const { DsqlSigner } = await import("@aws-sdk/dsql-signer");
    const region =
      process.env.AWS_REGION?.trim() || /\.dsql\.([a-z0-9-]+)\.on\.aws$/.exec(host)?.[1];
    const signer = new DsqlSigner({ hostname: host, region });
    password =
      (process.env.PGUSER ?? "admin") === "admin"
        ? await signer.getDbConnectAdminAuthToken()
        : await signer.getDbConnectAuthToken();
  }
  for (let attempt = 1; ; attempt += 1) {
    const client = new pg.Client({ password, ssl: { rejectUnauthorized: true } });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      const codes = errorCodes(error);
      if (attempt < 4 && codes.some((code) => TRANSIENT_NETWORK.has(code))) {
        console.log(`connect attempt ${attempt} failed (${codes.join(", ")}); retrying`);
        await sleep(1000 * attempt);
        continue;
      }
      throw error;
    }
  }
}

async function withRetry(label, run) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (RETRYABLE.has(error.code) && attempt < MAX_ATTEMPTS) {
        await sleep(250 * 2 ** attempt);
        continue;
      }
      error.message = `${label}: ${error.message}`;
      throw error;
    }
  }
}

async function inTransaction(client, sql, params) {
  await client.query("BEGIN");
  try {
    const result = await client.query(sql, params);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function ensureTrackingTable(client) {
  await withRetry("create tracking table", () =>
    inTransaction(
      client,
      `CREATE TABLE IF NOT EXISTS "${TRACKING_TABLE}" (
        name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        blocks_total INTEGER NOT NULL,
        blocks_applied INTEGER NOT NULL,
        started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        finished_at TIMESTAMPTZ
      )`,
    ),
  );
}

async function waitForRunningJobs(client) {
  const { rows } = await client.query(
    "SELECT job_id FROM sys.jobs WHERE status IN ('submitted', 'processing')",
  );
  for (const { job_id: jobId } of rows) {
    await withRetry(`wait for job ${jobId}`, () => client.query("CALL sys.wait_for_job($1)", [jobId]));
  }
}

async function readApplied(client) {
  const { rows } = await client.query(`SELECT * FROM "${TRACKING_TABLE}"`);
  return new Map(rows.map((row) => [row.name, row]));
}

async function status() {
  const client = await connect();
  try {
    await ensureTrackingTable(client);
    const applied = await readApplied(client);
    for (const migration of loadDsqlMigrations()) {
      const row = applied.get(migration.name);
      const state = !row
        ? "pending"
        : row.finished_at
          ? row.checksum === migration.checksum
            ? "applied"
            : "applied, but the file has changed since"
          : `partial (${row.blocks_applied}/${row.blocks_total} blocks)`;
      console.log(`${migration.name}: ${state}`);
    }
  } finally {
    await client.end();
  }
}

async function deploy() {
  const client = await connect();
  try {
    await ensureTrackingTable(client);
    const applied = await readApplied(client);
    let ran = 0;

    for (const migration of loadDsqlMigrations()) {
      const row = applied.get(migration.name);
      if (row && row.checksum !== migration.checksum) {
        throw new Error(
          `${migration.name} changed after it was ${row.finished_at ? "applied" : "started"}; ` +
            "add a new migration instead of editing this one",
        );
      }
      if (row?.finished_at) {
        continue;
      }

      let next = row?.blocks_applied ?? 0;
      const resuming = Boolean(row);
      if (resuming) {
        await waitForRunningJobs(client);
      }
      if (!row) {
        await withRetry(`${migration.name}: record start`, () =>
          inTransaction(
            client,
            `INSERT INTO "${TRACKING_TABLE}" (name, checksum, blocks_total, blocks_applied)
             VALUES ($1, $2, $3, 0)`,
            [migration.name, migration.checksum, migration.blocks.length],
          ),
        );
      }
      console.log(`${migration.name}: applying blocks ${next + 1}-${migration.blocks.length}`);

      for (; next < migration.blocks.length; next += 1) {
        const label = `${migration.name} block ${next + 1}/${migration.blocks.length}`;
        const firstResumedBlock = resuming && next === row.blocks_applied;
        let result;
        try {
          result = await withRetry(label, () => inTransaction(client, migration.blocks[next]));
        } catch (error) {
          if (!firstResumedBlock || !ALREADY_EXISTS.has(error.code)) {
            throw error;
          }
          console.log(`${label}: already applied by the interrupted run`);
          result = { rows: [] };
        }
        const jobId = result.rows?.[0]?.job_id;
        if (jobId) {
          await withRetry(`${label} index job`, () =>
            client.query("CALL sys.wait_for_job($1)", [jobId]),
          );
        }
        // DSQL keeps DDL and DML in separate transactions, so progress is
        // recorded right after the block commits.
        await withRetry(`${label} record progress`, () =>
          inTransaction(
            client,
            `UPDATE "${TRACKING_TABLE}" SET blocks_applied = $2 WHERE name = $1`,
            [migration.name, next + 1],
          ),
        );
      }

      await withRetry(`${migration.name}: record finish`, () =>
        inTransaction(
          client,
          `UPDATE "${TRACKING_TABLE}" SET finished_at = now() WHERE name = $1`,
          [migration.name],
        ),
      );
      ran += 1;
      console.log(`${migration.name}: done`);
    }

    console.log(ran === 0 ? "Nothing to apply" : `Applied ${ran} migration(s)`);
  } finally {
    await client.end();
  }
}

// ── grant-app ────────────────────────────────────────────────────────────

const APP_ROLE = "app";
const IAM_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/;

/**
 * The Lambdas connect as the Postgres role "app", never as admin. "app" can
 * read and write the app's tables and nothing else: no DDL, and no access to
 * the migration tracking table. Safe to rerun; deploys run it after every
 * migration so new tables are covered.
 */
async function grantApp(roleArns) {
  if (roleArns.length === 0 || roleArns.some((arn) => !IAM_ROLE_ARN.test(arn))) {
    throw new Error("grant-app needs one or more IAM role ARNs");
  }
  const client = await connect();
  try {
    const run = (label, sql, params) => withRetry(label, () => client.query(sql, params));

    const { rows: roles } = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [APP_ROLE]);
    if (roles.length === 0) {
      await run("create role", `CREATE ROLE ${APP_ROLE} WITH LOGIN`);
      console.log(`created role ${APP_ROLE}`);
    }

    const { rows: mapped } = await client.query(
      "SELECT arn FROM sys.iam_pg_role_mappings WHERE pg_role_name = $1",
      [APP_ROLE],
    );
    const already = new Set(mapped.map((row) => row.arn));
    for (const arn of roleArns) {
      if (already.has(arn)) continue;
      // Utility statements take no bind parameters; the ARN was validated above.
      await run(`map ${arn}`, `AWS IAM GRANT ${APP_ROLE} TO '${arn}'`);
      console.log(`mapped ${arn} → ${APP_ROLE}`);
    }

    const { rows: schemaRows } = await client.query("SELECT current_schema() AS name");
    const schema = schemaRows[0].name;
    const { rows: tables } = await client.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = $1 AND table_type = 'BASE TABLE' AND table_name <> $2
        ORDER BY table_name`,
      [schema, TRACKING_TABLE],
    );
    const quote = (name) => `"${name.replaceAll('"', '""')}"`;
    // DSQL treats "public" as a system schema: every role may already use it,
    // and granting on it fails ("feature not supported on system entity").
    if (schema !== "public") {
      await run("schema usage", `GRANT USAGE ON SCHEMA ${quote(schema)} TO ${APP_ROLE}`);
    }
    for (const { table_name: table } of tables) {
      await run(
        `grant ${table}`,
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ${quote(schema)}.${quote(table)} TO ${APP_ROLE}`,
      );
    }
    console.log(`✓ ${APP_ROLE} can read and write ${tables.length} table(s) in ${schema}`);
  } finally {
    await client.end();
  }
}

const command = process.argv[2];
const commands = { check, status, deploy, "grant-app": () => grantApp(process.argv.slice(3)) };
if (!commands[command]) {
  console.error("usage: dsql-migrate.mjs <check|status|deploy|grant-app <role arn>...>");
  process.exit(2);
}
try {
  await commands[command]();
} catch (error) {
  console.error(`✗ ${describeError(error)}`);
  process.exit(1);
}
