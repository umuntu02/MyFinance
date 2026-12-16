import { execFileSync } from "node:child_process";
import { Client } from "pg";

import { resolveTestDatabaseUrl } from "./test-db-url.mjs";

// Runs once before the suite: makes sure the dedicated test database exists and
// is migrated to the current schema (same migrations as production, applied
// with `prisma migrate deploy`). Never touches any other database.
export default async function setup() {
  const testUrl = new URL(resolveTestDatabaseUrl());
  const dbName = testUrl.pathname.replace(/^\//, "");

  const adminUrl = new URL(testUrl.toString());
  adminUrl.pathname = "/postgres";
  adminUrl.search = "";
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (exists.rowCount === 0) {
      // Identifier comes from our own validated URL (ends with _test); quoted.
      await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
    }
  } finally {
    await admin.end();
  }

  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: testUrl.toString() },
  });
}
