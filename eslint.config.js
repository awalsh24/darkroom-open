import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

const unused = ["error", { args: "after-used", caughtErrors: "none", ignoreRestSiblings: true }];

export default [
  {
    ignores: [
      ".claude/**",
      "projects/**",
      "node_modules/**",
      "logs/**",
      "web/dist/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": unused,
      "no-empty": ["error", { allowEmptyCatch: true }],
      "@typescript-eslint/no-unused-expressions": ["error", { allowShortCircuit: true, allowTernary: true }],
    },
  },
  { files: ["server/**", "tools/**", "test/**", "mcp/**", "*.ts"], languageOptions: { globals: globals.node } },
  { files: ["web/**"], languageOptions: { globals: globals.browser } },
  // Films and everything else in the database are read over the network: a call that isn't awaited would run
  // late or not at all, so it fails the check instead.
  {
    files: ["server/**/*.ts", "mcp/**/*.ts", "tools/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/await-thenable": "error",
    },
  },
  // The tests read films from the database too: a call that isn't awaited can outlive its test and land after the
  // test's schema is dropped (schemas were re-created on dev), and spreading or testing a promise passes silently.
  {
    files: ["test/**/*.js", "test/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        // node:test's test() and its hooks return a promise the runner owns
        {
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["test", "it", "describe", "before", "after"] },
          ],
        },
      ],
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
    },
  },
  {
    files: ["e2e/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/await-thenable": "error",
    },
  },
  { files: ["shared/**"], languageOptions: { globals: { ...globals["shared-node-browser"] } } },
];
