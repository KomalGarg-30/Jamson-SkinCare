import assert from "node:assert/strict";
import test from "node:test";
import {
  buildConsultationSlots, cancellationRefundAmount, consultationSettlementAction,
  consultationPriceFromRupees, decryptPrivateValue, encryptPrivateValue, hasConsultationAccess,
  isValidConsultationDate,
} from "../lib/consultations";
import { coordinatorBookingNotice } from "../lib/consultation-email";
import { privateConsultationEvent } from "../lib/google-calendar";

const monday = "2025-01-06";
const mondayHours = [{ weekday: 1, startsAt: "09:00", endsAt: "11:00", breakStartsAt: null, breakEndsAt: null }];

test("consultation slots apply IST, notice, advance-window, break and buffer rules", () => {
  const slots = buildConsultationSlots({
    date: monday,
    availability: [{ ...mondayHours[0], breakStartsAt: "09:30", breakEndsAt: "09:45" }],
    durationMinutes: 15,
    bufferMinutes: 15,
    minNoticeMinutes: 60,
    advanceBookingDays: 30,
    now: new Date("2025-01-06T02:00:00.000Z"),
    bookings: [{ startsAt: new Date("2025-01-06T04:30:00.000Z"), endsAt: new Date("2025-01-06T04:45:00.000Z") }],
    timeOff: [],
  });
  assert.deepEqual(slots.map((slot) => slot.toISOString()), [
    "2025-01-06T03:30:00.000Z",
    "2025-01-06T05:00:00.000Z",
  ]);
});

test("consultation slots exclude time off and do not exceed booking horizon", () => {
  const slots = buildConsultationSlots({
    date: monday, availability: mondayHours, durationMinutes: 30, bufferMinutes: 0,
    minNoticeMinutes: 0, advanceBookingDays: 1, now: new Date("2025-01-05T06:30:00.000Z"),
    bookings: [],
    timeOff: [{ startsAt: new Date("2025-01-06T03:30:00.000Z"), endsAt: new Date("2025-01-06T04:00:00.000Z") }],
  });
  assert.deepEqual(slots.map((slot) => slot.toISOString()), [
    "2025-01-06T04:00:00.000Z", "2025-01-06T04:30:00.000Z", "2025-01-06T05:00:00.000Z",
  ]);
  assert.equal(isValidConsultationDate("2025-02-30"), false);
  assert.equal(isValidConsultationDate("2025-01-06"), true);
});

test("doctor pricing converts rupees to paise and disallows accidental zero-priced paid profiles", () => {
  assert.equal(consultationPriceFromRupees(false, 100), 10_000);
  assert.equal(consultationPriceFromRupees(true, 100), 0);
  assert.throws(() => consultationPriceFromRupees(false, 0), /price above ₹0/);
});

test("consultation privacy access is limited to the patient, assigned doctor and admins", () => {
  const record = { patientId: "patient", doctorUserId: "clinician" };
  assert.equal(hasConsultationAccess({ role: "user", actorId: "patient", ...record }), true);
  assert.equal(hasConsultationAccess({ role: "user", actorId: "other-patient", ...record }), false);
  assert.equal(hasConsultationAccess({ role: "admin", actorId: "patient", ...record }), true);
  assert.equal(hasConsultationAccess({ role: "doctor", actorId: "patient", ...record }), true);
  assert.equal(hasConsultationAccess({ role: "doctor", actorId: "clinician", ...record }), true);
  assert.equal(hasConsultationAccess({ role: "doctor", actorId: "other-clinician", ...record }), false);
  assert.equal(hasConsultationAccess({ role: "doctor", actorId: "clinician", ...record, doctorUserId: null }), false);
  assert.equal(hasConsultationAccess({ role: "admin", actorId: "admin", ...record }), true);
});

test("payment settlement confirms only a live hold and sends stale/conflicting payments to refund", () => {
  const now = new Date("2025-01-01T00:00:00.000Z");
  assert.equal(consultationSettlementAction({
    bookingStatus: "pending_payment", holdExpiresAt: new Date(now.getTime() + 60_000), hasConflict: false, now,
  }), "confirm");
  assert.equal(consultationSettlementAction({
    bookingStatus: "cancelled", holdExpiresAt: new Date(now.getTime() + 60_000), hasConflict: false, now,
  }), "refund");
  assert.equal(consultationSettlementAction({
    bookingStatus: "pending_payment", holdExpiresAt: new Date(now.getTime() - 1), hasConflict: false, now,
  }), "refund");
  assert.equal(consultationSettlementAction({
    bookingStatus: "pending_payment", holdExpiresAt: new Date(now.getTime() + 60_000), hasConflict: true, now,
  }), "refund");
});

test("cancellation refunds obey time policy and cannot exceed the remaining payment", () => {
  assert.equal(cancellationRefundAmount({
    totalAmount: 10_000, alreadyRefunded: 0, pendingRefunds: 0,
    hoursBeforeStart: 24, cancelBeforeHours: 24, refundPercent: 100,
  }), 10_000);
  assert.equal(cancellationRefundAmount({
    totalAmount: 10_000, alreadyRefunded: 2_000, pendingRefunds: 1_000,
    hoursBeforeStart: 12, cancelBeforeHours: 24, refundPercent: 100,
  }), 0);
  assert.equal(cancellationRefundAmount({
    totalAmount: 10_000, alreadyRefunded: 2_000, pendingRefunds: 1_000,
    hoursBeforeStart: 48, cancelBeforeHours: 24, refundPercent: 50,
  }), 5_000);
});

test("patient notes are encrypted at rest and decrypt only with the configured server key", () => {
  const previous = process.env.CONSULTATION_ENCRYPTION_KEY;
  const previousDatabase = process.env.DATABASE_URL;
  const previousJwt = process.env.JWT_SECRET;
  process.env.CONSULTATION_ENCRYPTION_KEY = "test-only-consultation-encryption-key-123456";
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  process.env.JWT_SECRET = "test-only-jwt-secret-for-consultations";
  try {
    const encrypted = encryptPrivateValue("private health reason");
    assert.equal(encrypted.includes("private health reason"), false);
    assert.equal(decryptPrivateValue(encrypted), "private health reason");
    process.env.CONSULTATION_ENCRYPTION_KEY = "different-test-encryption-secret-123456";
    assert.throws(() => decryptPrivateValue(encrypted));
  } finally {
    if (previous === undefined) delete process.env.CONSULTATION_ENCRYPTION_KEY;
    else process.env.CONSULTATION_ENCRYPTION_KEY = previous;
    if (previousDatabase === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabase;
    if (previousJwt === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwt;
  }
});

test("Google Calendar events use private generic appointment details", () => {
  const event = privateConsultationEvent({
    bookingId: "booking-id",
    startsAt: new Date("2025-01-06T03:30:00.000Z"),
    endsAt: new Date("2025-01-06T03:45:00.000Z"),
  });
  assert.equal(event.summary, "Private Decotrin consultation");
  assert.equal(event.visibility, "private");
  assert.equal(event.start.timeZone, "Asia/Kolkata");
  assert.equal(JSON.stringify(event).includes("patient"), false);
  assert.equal(JSON.stringify(event).includes("reason"), false);
});

test("booking notification emails include patient contact details without clinical notes", () => {
  const notice = coordinatorBookingNotice({
    kind: "confirmed",
    doctorName: "Dr Test",
    patientName: "Test Patient",
    patientEmail: "patient@example.test",
    patientPhone: "+919876543210",
    startsAt: new Date("2025-01-06T03:30:00.000Z"),
    meetingUrl: null,
  });
  assert.match(notice.text, /patient@example\.test/);
  assert.match(notice.text, /\+919876543210/);
  assert.match(notice.text, /Meeting link: Not added yet/);
  assert.doesNotMatch(notice.text, /private clinical details/);
});
