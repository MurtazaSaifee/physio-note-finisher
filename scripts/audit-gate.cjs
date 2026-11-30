#!/usr/bin/env node
/**
 * Dependency audit gate used by CI.
 *
 * Fails on any high or critical advisory unless the affected package is listed
 * in scripts/audit-exceptions.json with a reason and an expiry date. Expired
 * exceptions fail the gate too, so accepted risk is re-reviewed, not forgotten.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..");
const defaultExceptions = require("./audit-exceptions.json");
const BLOCKING = new Set(["high", "critical"]);

function runAudit(cwd = rootDir) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  try {
    return execFileSync(npmCmd, ["audit", "--json"], { cwd, encoding: "utf8" });
  } catch (error) {
    // npm audit exits non-zero when it finds anything; the JSON is still on stdout.
    if (error && typeof error.stdout === "string" && error.stdout.trim()) {
      return error.stdout;
    }
    throw error;
  }
}

/**
 * Evaluates a parsed `npm audit --json` payload against exception rules.
 * Fails closed when npm audit returns an error object or omits `vulnerabilities`.
 */
function evaluateAuditReport(report, options = {}) {
  if (!report || typeof report !== "object" || Array.isArray(report)) {
    throw new Error("npm audit returned an empty or invalid JSON report.");
  }
  if (report.error) {
    const detail = report.message || report.error.summary || "audit endpoint error";
    throw new Error(`npm audit failed: ${detail}`);
  }
  if (
    !report.vulnerabilities ||
    typeof report.vulnerabilities !== "object" ||
    Array.isArray(report.vulnerabilities)
  ) {
    throw new Error("npm audit report omitted the `vulnerabilities` map.");
  }

  const exceptions = options.exceptions ?? defaultExceptions;
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const byName = new Map(exceptions.map((entry) => [entry.package, entry]));
  const failures = [];
  const accepted = [];

  for (const [name, vuln] of Object.entries(report.vulnerabilities)) {
    if (!vuln || !BLOCKING.has(vuln.severity)) {
      continue;
    }
    const exception = byName.get(name);
    if (!exception) {
      failures.push(`${vuln.severity.padEnd(8)} ${name} (no exception)`);
    } else if (exception.expires < today) {
      failures.push(`${vuln.severity.padEnd(8)} ${name} (exception expired ${exception.expires})`);
    } else {
      accepted.push(`${vuln.severity.padEnd(8)} ${name}: ${exception.reason}`);
    }
  }

  return {
    totals: report.metadata?.vulnerabilities ?? {},
    accepted,
    failures,
  };
}

function main() {
  let report;
  try {
    report = JSON.parse(runAudit());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`\nAudit gate error: ${message}\n`);
    process.exit(1);
  }

  let result;
  try {
    result = evaluateAuditReport(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`\nAudit gate error: ${message}\n`);
    process.exit(1);
  }

  const { totals, accepted, failures } = result;
  process.stdout.write(
    `npm audit: ${totals.critical ?? 0} critical, ${totals.high ?? 0} high, ` +
      `${totals.moderate ?? 0} moderate, ${totals.low ?? 0} low\n`,
  );
  if (accepted.length > 0) {
    process.stdout.write(`\nAccepted (see scripts/audit-exceptions.json):\n  ${accepted.join("\n  ")}\n`);
  }
  if (failures.length > 0) {
    process.stderr.write(`\nBlocking advisories:\n  ${failures.join("\n  ")}\n`);
    process.exit(1);
  }
  process.stdout.write("\naudit gate: ok\n");
}

if (require.main === module) {
  main();
}

module.exports = { evaluateAuditReport, main, runAudit };
