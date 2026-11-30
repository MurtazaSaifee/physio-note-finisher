import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "../../..");
const auditGatePath = path.join(repoRoot, "scripts/audit-gate.cjs");

const { evaluateAuditReport } = require(auditGatePath) as {
  evaluateAuditReport: (
    report: unknown,
    options?: {
      exceptions?: Array<{ package: string; reason: string; expires: string }>;
      today?: string;
    },
  ) => {
    totals: Record<string, number>;
    accepted: string[];
    failures: string[];
  };
};

describe("audit gate", () => {
  it("fails closed when npm audit returns an error payload", () => {
    expect(() =>
      evaluateAuditReport({
        message: "request to https://registry.npmjs.org failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
        error: { summary: "", detail: "" },
      }),
    ).toThrow(/npm audit failed/);
  });

  it("fails closed when vulnerabilities map is omitted", () => {
    expect(() => evaluateAuditReport({ auditReportVersion: 2 })).toThrow(/vulnerabilities/);
  });

  it("blocks unexempted high/critical advisories and expired exceptions", () => {
    const result = evaluateAuditReport(
      {
        vulnerabilities: {
          "bad-pkg": { severity: "high" },
          "expired-pkg": { severity: "critical" },
          "allowed-pkg": { severity: "high" },
          "minor-pkg": { severity: "moderate" },
        },
        metadata: { vulnerabilities: { critical: 1, high: 2, moderate: 1, low: 0 } },
      },
      {
        today: "2026-11-30",
        exceptions: [
          { package: "expired-pkg", reason: "old", expires: "2026-11-01" },
          { package: "allowed-pkg", reason: "build only", expires: "2027-03-01" },
        ],
      },
    );

    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]).toContain("allowed-pkg");
    expect(result.failures).toEqual([
      "high     bad-pkg (no exception)",
      "critical expired-pkg (exception expired 2026-11-01)",
    ]);
  });

  it("passes cleanly when npm audit reports zero advisories", () => {
    const result = evaluateAuditReport({
      auditReportVersion: 2,
      vulnerabilities: {},
      metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0 } },
    });

    expect(result.failures).toEqual([]);
    expect(result.accepted).toEqual([]);
  });

  it("exits non-zero from the CLI when npm audit is offline", () => {
    const stubDir = mkdtempSync(path.join(tmpdir(), "audit-gate-offline-"));
    try {
      const stubNpm = path.join(stubDir, "npm");
      writeFileSync(
        stubNpm,
        [
          "#!/bin/sh",
          'printf \'{"message":"request failed: ENOTFOUND","error":{"summary":"","detail":""}}\\n\'',
          "exit 1",
        ].join("\n"),
      );
      chmodSync(stubNpm, 0o755);

      const run = spawnSync("node", [auditGatePath], {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, PATH: `${stubDir}:${process.env.PATH ?? ""}` },
      });

      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain("npm audit failed");
    } finally {
      rmSync(stubDir, { recursive: true, force: true });
    }
  });
});
