#!/usr/bin/env node
/**
 * Bundles the DSQL migration runner into one file the deploy job can run
 * with plain `node`, so the job that holds AWS credentials never runs
 * `npm install` (no package install scripts, no build tools):
 *
 *   backend/dist/deploy/scripts/dsql-migrate.mjs     runner + pg + DSQL signer
 *   backend/dist/deploy/prisma/dsql-migrations/...   the migrations it applies
 *
 * Same layout as backend/, because the runner finds its migrations at
 * ../prisma/dsql-migrations from its own folder.
 */
import { cpSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(backendDir, "dist", "deploy");
const outfile = join(outDir, "scripts", "dsql-migrate.mjs");

rmSync(outDir, { recursive: true, force: true });

await build({
  entryPoints: [join(backendDir, "scripts", "dsql-migrate.mjs")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // pg loads its optional native driver only when asked; it is not installed.
  external: ["pg-native"],
  // pg and the AWS SDK are CommonJS and call require() on Node built-ins.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  legalComments: "none",
  logLevel: "warning",
});

cpSync(join(backendDir, "prisma", "dsql-migrations"), join(outDir, "prisma", "dsql-migrations"), {
  recursive: true,
});

console.log(`✓ ${outfile} (${(statSync(outfile).size / 1024).toFixed(0)} KB) and its migrations`);
