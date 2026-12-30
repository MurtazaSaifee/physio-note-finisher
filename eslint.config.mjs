import eslint from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";
import { readFileSync } from "node:fs";

// Folders that git ignores (local tools, scratch space, build output) are
// never linted either, so a new local folder only needs a .gitignore line.
const gitIgnoredFolders = readFileSync(
  new URL(".gitignore", import.meta.url),
  "utf8",
)
  .split("\n")
  .map((line) => line.trim())
  .filter(
    (line) =>
      line.endsWith("/") && !line.startsWith("#") && !line.startsWith("!"),
  )
  .map((line) => {
    if (line.startsWith("/")) return `${line.slice(1)}**`;
    return line.startsWith("**/") ? `${line}**` : `**/${line}**`;
  });

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/tmp/**",
      "mobile/android/**",
      "mobile/.expo/**",
      "mobile/releases/**",
      "mobile/test-artifacts/**",
      "reports/**",
      "screenshots/**",
      ...gitIgnoredFolders,
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // TypeScript already reports undefined names.
      "no-undef": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
      "prefer-const": "error",
      // `interface Foo extends Bar {}` is a deliberate named alias in the contracts.
      "@typescript-eslint/no-empty-object-type": [
        "error",
        { allowInterfaces: "with-single-extends" },
      ],
    },
  },
  {
    files: ["**/*.{js,cjs,mjs}"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // Detox e2e specs are CommonJS run by Jest.
    files: ["**/*.cjs", "mobile/e2e/**/*.js"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    // Maestro runScript files run inside Maestro's Rhino-based JS engine,
    // which provides http and json, and each -e / env value as a global.
    files: ["mobile/.maestro/**/*.js"],
    languageOptions: {
      globals: {
        Java: "readonly",
        output: "writable",
        maestro: "readonly",
        http: "readonly",
        json: "readonly",
        API_URL: "readonly",
        LOGIN_EMAIL: "readonly",
        LOGIN_PASSWORD: "readonly",
        PATIENT_ID: "readonly",
        TEXT: "readonly",
        EXPECT: "readonly",
        TIMEOUT_MS: "readonly",
        WAIT_MS: "readonly",
      },
    },
  },
  {
    files: ["**/tests/**", "**/*.test.{ts,tsx}"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
