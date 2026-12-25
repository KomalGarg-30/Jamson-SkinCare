import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { loadEnvConfig } from "@next/env";
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";

loadEnvConfig(process.cwd());
neonConfig.webSocketConstructor = ws;

const connectionString = process.env.CONSULTATION_TEST_DATABASE_URL;

test("concurrent consultation reservations for one doctor cannot overlap", { skip: !connectionString }, async () => {
  if (!connectionString) return;
  const pool = new Pool({ connectionString, max: 3 });
  const suffix = randomUUID().replace(/-/g, "");
  const email = `consultation-test-${suffix}@example.test`;
  let patientId: string | undefined;
  let doctorId: string | undefined;
  const startsAt = new Date(Date.now() + 2 * 86_400_000);
  const endsAt = new Date(startsAt.getTime() + 15 * 60_000);

  try {
    const [patient] = (await pool.query(
      `INSERT INTO users (name, email, password_hash, role, email_verified)
       VALUES ('Consultation test', $1, 'test-only', 'user', true) RETURNING id`,
      [email],
    )).rows as Array<{ id: string }>;
    patientId = patient.id;
    const [doctor] = (await pool.query(
      `INSERT INTO doctors
         (slug, name, qualification, specialisation, registration_number, registration_council, description, is_visible)
       VALUES ($1, 'Concurrency test doctor', 'MBBS', 'General medicine', $2, 'Test council', 'Test profile', true)
       RETURNING id`,
      [`test-${suffix}`, suffix,],
    )).rows as Array<{ id: string }>;
    doctorId = doctor.id;

    const reserve = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT id FROM doctors WHERE id = $1 FOR UPDATE", [doctorId]);
        const [existing] = (await client.query(
          `SELECT id FROM consultation_bookings
           WHERE doctor_id = $1 AND starts_at < $3 AND ends_at > $2
             AND (status = 'confirmed' OR (status = 'pending_payment' AND hold_expires_at > now()))
           LIMIT 1`,
          [doctorId, startsAt, endsAt],
        )).rows as Array<{ id: string }>;
        if (existing) {
          await client.query("ROLLBACK");
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
        await client.query(
          `INSERT INTO consultation_bookings
             (doctor_id, patient_id, patient_name, patient_email, patient_phone, starts_at, ends_at, price,
              status, payment_status, patient_reason, consent_at)
           VALUES ($1, $2, 'Test patient', $3, '0000000000', $4, $5, 0,
                   'confirmed', 'not_required', 'test-encrypted-value', now())`,
          [doctorId, patientId, email, startsAt, endsAt],
        );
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
    const count = await pool.query(
      "SELECT count(*)::int AS count FROM consultation_bookings WHERE doctor_id = $1 AND starts_at = $2",
      [doctorId, startsAt],
    );
    assert.equal(Number((count.rows[0] as { count: number }).count), 1);
  } finally {
    if (doctorId) await pool.query("DELETE FROM consultation_bookings WHERE doctor_id = $1", [doctorId]);
    if (doctorId) await pool.query("DELETE FROM doctors WHERE id = $1", [doctorId]);
    if (patientId) await pool.query("DELETE FROM users WHERE id = $1", [patientId]);
    await pool.end();
  }
});
