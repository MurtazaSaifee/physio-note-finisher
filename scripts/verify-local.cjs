#!/usr/bin/env node

const { execFileSync } = require("node:child_process");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

const steps = [
  { label: "React doctor", command: npmCmd, args: ["run", "react-doctor"] },
  { label: "Prisma doctor", command: npmCmd, args: ["run", "doctor:prisma"] },
  { label: "Lint", command: npmCmd, args: ["run", "lint"] },
  { label: "Typecheck", command: npmCmd, args: ["run", "typecheck"] },
  {
    label: "DSQL migrations check",
    command: npmCmd,
    args: ["--workspace", "backend", "run", "dsql:migrate", "--", "check"],
  },
  {
    label: "Lambda bundles build",
    command: npmCmd,
    args: ["--workspace", "backend", "run", "build:lambda"],
  },
  { label: "Tests", command: npmCmd, args: ["run", "test"] },
  {
    label: "CI backend test",
    command: npmCmd,
    args: ["run", "test:ci:backend"],
  },
];

function main() {
  for (const [index, step] of steps.entries()) {
    process.stdout.write(
      `\n== [${index + 1}/${steps.length}] ${step.label} ==\n`,
    );
    execFileSync(step.command, step.args, {
      cwd: rootDir,
      env: process.env,
      stdio: "inherit",
    });
  }

  process.stdout.write("\nverify:local: ok\n");
}

main();
