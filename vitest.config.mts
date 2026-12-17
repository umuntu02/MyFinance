import path from "node:path";
import { defineConfig } from "vitest/config";

import { resolveTestDatabaseUrl } from "./tests/test-db-url.mjs";

// Tests never touch the real database: every test process is pointed at a
// dedicated `*_test` database (created + migrated by tests/global-setup.ts) and
// only ever writes fictitious data into it.
const testDatabaseUrl = resolveTestDatabaseUrl();

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    globalSetup: ["tests/global-setup.ts"],
    env: { DATABASE_URL: testDatabaseUrl },
    // DB tests share one database: run files one after another.
    fileParallelism: false,
  },
});
