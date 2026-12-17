// Fill a TEST account with fictitious transactions (performance checks, demos).
//
//   node scripts/seed-fake-data.mjs <email> [count=5000]
//
// Refuses to run unless DATABASE_URL points at a database whose name ends with
// "_test", and only adds rows to the given account (never deletes anything).
// Every label is invented ("Fictive …"); no real bank data is involved.
import "dotenv/config";
import pg from "pg";

const [email, countArg] = process.argv.slice(2);
const count = Number(countArg ?? 5000);
const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

if (!email || !Number.isInteger(count) || count <= 0) {
  console.error("Usage: node scripts/seed-fake-data.mjs <email> [count]");
  process.exit(1);
}
const dbName = new URL(url).pathname.replace(/^\//, "");
if (!dbName.endsWith("_test")) {
  console.error(`Refusing to seed "${dbName}": the database name must end with "_test".`);
  process.exit(1);
}

const MERCHANTS = [
  ["Fictive Supermarket", "Food & Dining"],
  ["Fictive Bakery", "Food & Dining"],
  ["Fictive Rail", "Transport"],
  ["Fictive Fuel", "Transport"],
  ["Fictive Power Co", "Utilities"],
  ["Fictive Mobile", "Utilities"],
  ["Fictive Cinema", "Entertainment"],
  ["Fictive Pharmacy", "Healthcare"],
  ["Fictive Store", "Shopping"],
  ["Fictive Rent", "Housing"],
];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const user = await client.query('SELECT id FROM "user" WHERE email = $1', [email]);
  if (user.rowCount === 0) throw new Error(`No user with email ${email} in ${dbName}.`);
  const userId = user.rows[0].id;

  const DAY = 86_400_000;
  const start = Date.UTC(2024, 0, 1);
  const spanDays = Math.round((Date.UTC(2026, 11, 15) - start) / DAY);
  const values = [];
  const params = [];
  for (let i = 0; i < count; i++) {
    const [label, category] = MERCHANTS[i % MERCHANTS.length];
    const date = new Date(start + ((i * 7919) % spanDays) * DAY).toISOString().slice(0, 10);
    const amount = (((i * 37) % 20000) / 100 + 1).toFixed(2);
    const p = params.length;
    values.push(`(gen_random_uuid()::text, $${p + 1}::date, $${p + 2}, $${p + 3}, $${p + 4}::numeric, 'Paid', now(), $${p + 5})`);
    params.push(date, `${label} #${i + 1}`, category, amount, userId);
  }
  // Insert in chunks to stay under the bind-parameter limit.
  const per = 1000;
  for (let i = 0; i < values.length; i += per) {
    const chunk = values.slice(i, i + per);
    const offset = i * 5;
    const sql =
      'INSERT INTO "Expense" (id, date, description, category, amount, status, "updatedAt", "userId") VALUES ' +
      chunk.map((v) => v.replace(/\$(\d+)/g, (_, n) => `$${Number(n) - offset}`)).join(",");
    await client.query(sql, params.slice(offset, offset + chunk.length * 5));
  }
  console.log(`Added ${count} fictitious expenses to ${email} in ${dbName}.`);
} finally {
  await client.end();
}
