import "dotenv/config";

// Resolve the URL of the TEST database.
//
// - TEST_DATABASE_URL wins when set.
// - Otherwise it is derived from DATABASE_URL by swapping the database name for
//   "<name>_test" (same server, separate database).
//
// Safety net: the resolved database name MUST end with "_test", so a
// misconfiguration can never point the test suite at real data.
export function resolveTestDatabaseUrl(): string {
  const explicit = process.env.TEST_DATABASE_URL;
  let url: URL;
  if (explicit) {
    url = new URL(explicit);
  } else {
    const base = process.env.DATABASE_URL;
    if (!base) {
      throw new Error("Set TEST_DATABASE_URL (or DATABASE_URL) to run the tests.");
    }
    url = new URL(base);
    const name = url.pathname.replace(/^\//, "");
    if (!name.endsWith("_test")) url.pathname = `/${name}_test`;
  }

  const dbName = url.pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) {
    throw new Error(`Refusing to run tests on database "${dbName}": its name must end with "_test".`);
  }
  return url.toString();
}
