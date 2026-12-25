import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadEnvConfig } from "@next/env";
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";

loadEnvConfig(process.cwd());
neonConfig.webSocketConstructor = ws;

const connectionString = process.env.COUPON_TEST_DATABASE_URL ??
  (process.env.COUPON_TEST_USE_STAGING_DATABASE_URL === "true" ? process.env.DATABASE_URL : undefined);

test("concurrent reservations cannot exceed a coupon's total usage limit", { skip: !connectionString }, async () => {
  if (!connectionString) return;
  const pool = new Pool({ connectionString, max: 3 });
  const code = `STG-${randomUUID().replace(/-/g, "").toUpperCase()}`;
  let couponId: string | undefined;

  try {
    const [coupon] = (await pool.query(
      `INSERT INTO coupons (code, kind, type, value, starts_at, expires_at, min_order, max_uses, used_count, is_active, applies_to_all)
       VALUES ($1, 'influencer', 'percentage', 10, now(), now() + interval '1 day', 0, 1, 0, true, true)
       RETURNING id`,
      [code],
    )).rows as Array<{ id: string }>;
    couponId = coupon.id;

    const reserve = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const [current] = (await client.query(
          "SELECT used_count, max_uses FROM coupons WHERE id = $1 FOR UPDATE",
          [couponId],
        )).rows as Array<{ used_count: number; max_uses: number }>;
        if (current.used_count >= current.max_uses) {
          await client.query("ROLLBACK");
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
        await client.query("UPDATE coupons SET used_count = used_count + 1 WHERE id = $1", [couponId]);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    };

    const results = await Promise.all([reserve(), reserve()]);
    assert.equal(results.filter(Boolean).length, 1);
    const [updated] = (await pool.query("SELECT used_count FROM coupons WHERE id = $1", [couponId]))
      .rows as Array<{ used_count: number }>;
    assert.equal(updated.used_count, 1);
  } finally {
    if (couponId) await pool.query("DELETE FROM coupons WHERE id = $1", [couponId]);
    await pool.end();
  }
});
