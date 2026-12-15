import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { provision } from "./auth.ts";
import * as schema from "./db/schema.ts";
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await provision(
    drizzle(pool, { schema }),
    process.argv[2] ?? "",
    readFileSync(0, "utf8").replace(/\r?\n$/, ""),
    process.argv[3] === "--admin",
  );
} catch {
  console.error(
    "Account creation failed. Check username, password length, database and duplicate accounts.",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
