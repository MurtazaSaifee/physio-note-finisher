#!/usr/bin/env node
/**
 * Builds the two Lambda packages:
 *
 *   backend/dist/lambda/api/index.js      → handler "index.handler"
 *   backend/dist/lambda/worker/index.js   → handler "index.handler"
 *   backend/dist/lambda/{api,worker}.zip  → what Terraform uploads
 *
 * Each package is one bundled file plus pdfkit's font metrics (pdfkit reads
 * them from `<bundle dir>/data/*.afm` at run time). Target: Node.js 22 on
 * arm64. The bundle is CommonJS because Prisma's generated client and pdfkit
 * are CommonJS and pdfkit relies on __dirname.
 *
 * Run `npm run prisma:generate` first (the build script does it).
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const require = createRequire(import.meta.url);
const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = join(backendDir, "dist", "lambda");
const pdfkitData = join(dirname(require.resolve("pdfkit/package.json")), "js", "data");

const FUNCTIONS = [
  { name: "api", entry: "src/lambda/api.ts" },
  { name: "worker", entry: "src/lambda/worker.ts" },
];

// Keeps zips byte-identical across builds of the same source, so Terraform
// only redeploys a function whose code really changed.
const FIXED_MTIME = "202601010000.00";

function sizeOf(path) {
  return `${(statSync(path).size / 1024 / 1024).toFixed(1)} MB`;
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

rmSync(outRoot, { recursive: true, force: true });

for (const fn of FUNCTIONS) {
  const outDir = join(outRoot, fn.name);
  mkdirSync(outDir, { recursive: true });

  const result = await build({
    entryPoints: [join(backendDir, fn.entry)],
    outfile: join(outDir, "index.js"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    minify: true,
    sourcemap: "external",
    legalComments: "none",
    metafile: true,
    logLevel: "warning",
    // Optional native speed-ups that the code paths we use never load.
    external: ["pg-native", "fsevents"],
  });

  writeFileSync(join(outDir, "..", `${fn.name}.meta.json`), JSON.stringify(result.metafile));
  cpSync(pdfkitData, join(outDir, "data"), { recursive: true });
  // Pin the module type, so the bundle loads as CommonJS both in Lambda and
  // locally (backend/package.json says "type": "module").
  writeFileSync(join(outDir, "package.json"), `${JSON.stringify({ type: "commonjs" })}\n`);

  // Deterministic zip: sorted entries, fixed timestamps, no extra attributes.
  const files = listFiles(outDir)
    .filter((file) => !file.endsWith(".map"))
    .map((file) => relative(outDir, file))
    .sort();
  for (const file of files) {
    execFileSync("touch", ["-t", FIXED_MTIME, join(outDir, file)]);
  }
  const zipPath = join(outRoot, `${fn.name}.zip`);
  execFileSync("zip", ["-q", "-X", "-D", zipPath, ...files], { cwd: outDir });

  console.log(`${fn.name}: ${relative(backendDir, zipPath)} (${sizeOf(zipPath)} zipped)`);
}
