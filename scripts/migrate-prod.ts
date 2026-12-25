import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { loadEnvConfig } from "@next/env";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { resolve } from "node:path";
import ws from "ws";

loadEnvConfig(process.cwd());
neonConfig.webSocketConstructor = ws;

const configuredMigrationUrl = process.env.DATABASE_URL_UNPOOLED?.trim();
const migrationUrl = configuredMigrationUrl && !new URL(configuredMigrationUrl).hostname.includes("-pooler")
  ? configuredMigrationUrl
  : process.env.DATABASE_URL;
if (!migrationUrl) {
  throw new Error("Set DATABASE_URL or DATABASE_URL_UNPOOLED before running production migrations.");
}
if (!configuredMigrationUrl || configuredMigrationUrl.includes("-pooler")) {
  console.warn("DATABASE_URL_UNPOOLED is not set; running migrations with DATABASE_URL.");
}

async function migrateProduction() {
  const pool = new Pool({ connectionString: migrationUrl, max: 1 });
  let needsBaseline = false;
  try {
    const { rows } = await pool.query(
      "SELECT to_regclass('public.users') AS users_table, to_regclass('public.products') AS products_table, to_regclass('drizzle.__drizzle_migrations') AS drizzle_migrations, to_regclass('public.__drizzle_migrations') AS public_migrations",
    );
    const state = rows[0] as {
      users_table: string | null;
      products_table: string | null;
      drizzle_migrations: string | null;
      public_migrations: string | null;
    };
    const historyTable = state.drizzle_migrations || state.public_migrations;
    const existingApplicationSchema = Boolean(state.users_table || state.products_table);
    let migrationCount = 0;
    if (historyTable) {
      const { rows: migrationRows } = await pool.query(
        `SELECT count(*)::int AS count FROM ${historyTable}`,
      );
      migrationCount = Number((migrationRows[0] as { count: number }).count);
    }
    if (existingApplicationSchema && migrationCount === 0) {
      const snapshot = JSON.parse(readFileSync(resolve("drizzle/meta/0008_snapshot.json"), "utf8")) as {
        tables: Record<string, { columns: Record<string, unknown> }>;
      };
      const expected = new Map(Object.entries(snapshot.tables).map(([table, value]) => [
        table.replace(/^public\./, ""),
        new Set(Object.keys(value.columns)),
      ]));
      const { rows: columnRows } = await pool.query(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> '__drizzle_migrations'",
      );
      const actual = new Map<string, Set<string>>();
      for (const row of columnRows as Array<{ table_name: string; column_name: string }>) {
        const columns = actual.get(row.table_name) ?? new Set<string>();
        columns.add(row.column_name);
        actual.set(row.table_name, columns);
      }
      const schemaMatches = expected.size === actual.size && [...expected].every(([table, columns]) => {
        const actualColumns = actual.get(table);
        return actualColumns?.size === columns.size && [...columns].every((column) => actualColumns.has(column));
      });
      if (!schemaMatches) {
        throw new Error("Existing database schema does not match the pre-coupon migration baseline; refusing to alter it.");
      }

      const journal = JSON.parse(readFileSync(resolve("drizzle/meta/_journal.json"), "utf8")) as {
        entries: Array<{ tag: string; when: number }>;
      };
      const baseline = journal.entries.find((entry) => entry.tag === "0008_optimal_synch");
      if (!baseline) throw new Error("The verified Drizzle baseline migration could not be found.");
      const baselineSql = readFileSync(resolve(`drizzle/${baseline.tag}.sql`));
      const baselineHash = createHash("sha256").update(baselineSql).digest("hex");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["jamson-drizzle-baseline"]);
        if (!historyTable) {
          await client.query('CREATE SCHEMA IF NOT EXISTS "drizzle"');
          await client.query('CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)');
        }
        const target = historyTable === "public.__drizzle_migrations"
          ? '"public"."__drizzle_migrations"'
          : '"drizzle"."__drizzle_migrations"';
        const { rows: existing } = await client.query(`SELECT count(*)::int AS count FROM ${target}`);
        if (Number((existing[0] as { count: number }).count) === 0) {
          await client.query(`INSERT INTO ${target} (hash, created_at) VALUES ($1, $2)`, [baselineHash, baseline.when]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      needsBaseline = true;
    }
    if (needsBaseline) {
      console.warn("Verified the existing database against the pre-coupon schema; applying pending migrations from that baseline.");
    }
    await migrate(drizzle(pool), { migrationsFolder: resolve("drizzle") });
  } finally {
    await pool.end();
  }
}

migrateProduction().catch((error: unknown) => {
  console.error("Production migration failed:", error);
  process.exitCode = 1;
});
