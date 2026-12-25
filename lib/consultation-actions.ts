import { and, eq, gt, inArray, lt, ne, or, sql } from "drizzle-orm";
import {
  consultationAuditLogs, consultationBookings, consultationPayments, consultationRefunds,
  doctors, doctorTimeOff, doctorWeeklyAvailability, settings,
} from "@/db/schema";
import { db } from "@/lib/db";
import { buildConsultationSlots, cancellationRefundAmount, encryptPrivateValue } from "@/lib/consultations";
import { razorpayClient } from "@/lib/payment-service";

async function createGatewayRefund(input: {
  refundId: string; paymentId: string; bookingId: string; amount: number; providerPaymentId: string;
}) {
  try {
    const result = await razorpayClient().payments.refund(input.providerPaymentId, {
      amount: input.amount,
      notes: { consultationRefundId: input.refundId, bookingId: input.bookingId },
    });
    await db.update(consultationRefunds).set({
      providerRefundId: result.id, status: "pending", updatedAt: new Date(),
    }).where(eq(consultationRefunds.id, input.refundId));
    return "pending" as const;
  } catch {
    await db.transaction(async (tx) => {
      await tx.update(consultationRefunds).set({ status: "failed", updatedAt: new Date() })
        .where(eq(consultationRefunds.id, input.refundId));
      const [payment] = await tx.select().from(consultationPayments)
        .where(eq(consultationPayments.id, input.paymentId)).for("update").limit(1);
      if (payment && payment.providerPaymentId === input.providerPaymentId) {
        const [otherPending] = await tx.select({ id: consultationRefunds.id }).from(consultationRefunds)
          .where(and(
            eq(consultationRefunds.paymentId, input.paymentId),
            inArray(consultationRefunds.status, ["pending", "requested"]),
            or(
              eq(consultationRefunds.providerPaymentId, input.providerPaymentId),
              sql`${consultationRefunds.providerPaymentId} IS NULL`,
            ),
          )).limit(1);
        if (!otherPending) {
          await tx.update(consultationPayments).set({ status: "paid", updatedAt: new Date() })
            .where(eq(consultationPayments.id, input.paymentId));
          await tx.update(consultationBookings).set({ paymentStatus: "paid", updatedAt: new Date() })
            .where(eq(consultationBookings.id, input.bookingId));
        }
      }
      await tx.insert(consultationAuditLogs).values({
        bookingId: input.bookingId, action: "refund_gateway_failed",
        metadata: { refundId: input.refundId },
      });
    });
    return "failed" as const;
  }
}

export async function cancelConsultation(bookingId: string, actorUserId: string) {
  const result = await db.transaction(async (tx) => {
    const [booking] = await tx.select().from(consultationBookings)
      .where(eq(consultationBookings.id, bookingId)).for("update").limit(1);
    if (!booking) return { ok: false as const, error: "Consultation not found.", status: 404 as const };
    if (!["confirmed", "pending_payment"].includes(booking.status)) {
      return { ok: false as const, error: "Only active consultations can be cancelled.", status: 409 as const };
    }
    const now = new Date();
    const policy = await tx.select().from(settings).where(or(
      eq(settings.key, "consultation_cancel_before_hours"),
      eq(settings.key, "consultation_refund_percent"),
    ));
    const policyValues = Object.fromEntries(policy.map((item) => [item.key, Number(item.value)]));
    const hoursBefore = (booking.startsAt.getTime() - now.getTime()) / 3_600_000;
    const refundPercent = hoursBefore >= (policyValues.consultation_cancel_before_hours ?? 24)
      ? (policyValues.consultation_refund_percent ?? 100) : 0;
    await tx.update(consultationBookings).set({
      status: "cancelled", canceledAt: now, holdExpiresAt: null,
      calendarSyncPending: booking.calendarSyncPending || Boolean(booking.googleCalendarEventId),
      calendarSyncStartedAt: null, updatedAt: now,
    }).where(eq(consultationBookings.id, booking.id));

    let refund: { refundId: string; paymentId: string; amount: number; providerPaymentId: string } | null = null;
    if (booking.price > 0) {
      const [payment] = await tx.select().from(consultationPayments)
        .where(eq(consultationPayments.bookingId, booking.id)).for("update").limit(1);
      if (payment?.status === "paid" && payment.providerPaymentId && refundPercent > 0) {
        const [pending] = await tx.select({
          amount: sql<number>`COALESCE(sum(${consultationRefunds.amount}), 0)::int`,
        }).from(consultationRefunds).where(and(
          eq(consultationRefunds.paymentId, payment.id),
          or(eq(consultationRefunds.status, "pending"), eq(consultationRefunds.status, "requested")),
          or(
            eq(consultationRefunds.providerPaymentId, payment.providerPaymentId),
            sql`${consultationRefunds.providerPaymentId} IS NULL`,
          ),
        ));
        const amount = cancellationRefundAmount({
          totalAmount: payment.amount, alreadyRefunded: payment.refundedAmount,
          pendingRefunds: pending?.amount ?? 0, hoursBeforeStart: hoursBefore,
          cancelBeforeHours: policyValues.consultation_cancel_before_hours ?? 24,
          refundPercent: policyValues.consultation_refund_percent ?? 100,
        });
        if (amount > 0) {
          const [refundRow] = await tx.insert(consultationRefunds).values({
            paymentId: payment.id, bookingId: booking.id, amount,
            reason: "Customer cancellation under consultation refund policy.",
            createdBy: actorUserId, status: "requested", providerPaymentId: payment.providerPaymentId,
          }).returning({ id: consultationRefunds.id });
          await tx.update(consultationPayments).set({ status: "refund_pending", updatedAt: now })
            .where(eq(consultationPayments.id, payment.id));
          await tx.update(consultationBookings).set({ paymentStatus: "refund_pending", updatedAt: now })
            .where(eq(consultationBookings.id, booking.id));
          refund = { refundId: refundRow.id, paymentId: payment.id, amount, providerPaymentId: payment.providerPaymentId };
        }
      }
    }
    await tx.insert(consultationAuditLogs).values({
      bookingId: booking.id, actorUserId, action: "booking_cancelled",
      metadata: { priorStatus: booking.status, refundAmount: refund?.amount ?? 0 },
    });
    return { ok: true as const, bookingId: booking.id, refund };
  });
  if (!result.ok) return { error: result.error, status: result.status };
  if (!result.refund) return { bookingId: result.bookingId, refundStatus: "none" as const };
  const status = await createGatewayRefund({
    ...result.refund, bookingId: result.bookingId,
    providerPaymentId: result.refund.providerPaymentId,
  });
  return { bookingId: result.bookingId, refundStatus: status };
}

export async function rescheduleConsultation(bookingId: string, actorUserId: string, startsAt: Date) {
  return db.transaction(async (tx) => {
    const [booking] = await tx.select().from(consultationBookings)
      .where(eq(consultationBookings.id, bookingId)).for("update").limit(1);
    if (!booking) return { ok: false as const, error: "Consultation not found.", status: 404 as const };
    if (booking.status !== "confirmed") return { error: "Only confirmed consultations can be rescheduled.", status: 409 as const };
    const [doctor] = await tx.select().from(doctors)
      .where(eq(doctors.id, booking.doctorId)).for("update").limit(1);
    if (!doctor) return { error: "Doctor is no longer available.", status: 409 as const };
    const dateParts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(startsAt);
    const date = `${dateParts.find((part) => part.type === "year")?.value}-${dateParts.find((part) => part.type === "month")?.value}-${dateParts.find((part) => part.type === "day")?.value}`;
    const dayStart = new Date(`${date}T00:00:00+05:30`);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const now = new Date();
    const [availability, otherBookings, timeOff] = await Promise.all([
      tx.select().from(doctorWeeklyAvailability).where(eq(doctorWeeklyAvailability.doctorId, doctor.id)),
      tx.select({ startsAt: consultationBookings.startsAt, endsAt: consultationBookings.endsAt })
        .from(consultationBookings).where(and(
          eq(consultationBookings.doctorId, doctor.id), ne(consultationBookings.id, booking.id),
          lt(consultationBookings.startsAt, dayEnd), gt(consultationBookings.endsAt, dayStart),
          or(eq(consultationBookings.status, "confirmed"), and(
            eq(consultationBookings.status, "pending_payment"), gt(consultationBookings.holdExpiresAt, now),
          )),
        )),
      tx.select({ startsAt: doctorTimeOff.startsAt, endsAt: doctorTimeOff.endsAt })
        .from(doctorTimeOff).where(and(
          eq(doctorTimeOff.doctorId, doctor.id), lt(doctorTimeOff.startsAt, dayEnd), gt(doctorTimeOff.endsAt, dayStart),
        )),
    ]);
    const available = buildConsultationSlots({
      date, availability, durationMinutes: doctor.durationMinutes, bufferMinutes: doctor.bufferMinutes,
      minNoticeMinutes: doctor.minNoticeMinutes, advanceBookingDays: doctor.advanceBookingDays,
      now, bookings: otherBookings, timeOff,
    }).some((slot) => slot.getTime() === startsAt.getTime());
    if (!available) return { error: "That slot is no longer available. Choose another time.", status: 409 as const };
    const endsAt = new Date(startsAt.getTime() + doctor.durationMinutes * 60_000);
    await tx.update(consultationBookings).set({
      startsAt, endsAt, reminder24SentAt: null, reminder1SentAt: null,
      calendarSyncPending: true, calendarSyncStartedAt: null, updatedAt: now,
    }).where(eq(consultationBookings.id, booking.id));
    await tx.insert(consultationAuditLogs).values({
      bookingId: booking.id, actorUserId, action: "booking_rescheduled",
      metadata: { from: booking.startsAt.toISOString(), to: startsAt.toISOString() },
    });
    return { bookingId: booking.id, startsAt, endsAt };
  });
}

export async function requestConsultationRefund(input: {
  bookingId: string; actorUserId: string; amount: number; reason: string;
}) {
  const result = await db.transaction(async (tx) => {
    const [booking] = await tx.select().from(consultationBookings)
      .where(eq(consultationBookings.id, input.bookingId)).for("update").limit(1);
    if (!booking) return { error: "Consultation not found.", status: 404 as const };
    const [payment] = await tx.select().from(consultationPayments)
      .where(eq(consultationPayments.bookingId, booking.id)).for("update").limit(1);
    if (!payment || !payment.providerPaymentId || !["paid", "refund_pending"].includes(payment.status)) {
      return { ok: false as const, error: "This consultation payment is not refundable.", status: 409 as const };
    }
    const [pending] = await tx.select({
      amount: sql<number>`COALESCE(sum(${consultationRefunds.amount}), 0)::int`,
    }).from(consultationRefunds).where(and(
      eq(consultationRefunds.paymentId, payment.id),
      or(eq(consultationRefunds.status, "pending"), eq(consultationRefunds.status, "requested")),
      or(
        eq(consultationRefunds.providerPaymentId, payment.providerPaymentId),
        sql`${consultationRefunds.providerPaymentId} IS NULL`,
      ),
    ));
    if (input.amount > payment.amount - payment.refundedAmount - (pending?.amount ?? 0)) {
      return { ok: false as const, error: "Refund amount exceeds the remaining paid amount.", status: 400 as const };
    }
    const [refund] = await tx.insert(consultationRefunds).values({
      paymentId: payment.id, bookingId: booking.id, amount: input.amount, reason: input.reason,
      createdBy: input.actorUserId, status: "requested", providerPaymentId: payment.providerPaymentId,
    }).returning({ id: consultationRefunds.id });
    await tx.update(consultationPayments).set({ status: "refund_pending", updatedAt: new Date() })
      .where(eq(consultationPayments.id, payment.id));
    await tx.insert(consultationAuditLogs).values({
      bookingId: booking.id, actorUserId: input.actorUserId, action: "refund_requested",
      metadata: { amount: input.amount, refundId: refund.id },
    });
    return { ok: true as const, refundId: refund.id, paymentId: payment.id, amount: input.amount, providerPaymentId: payment.providerPaymentId };
  });
  if (!result.ok) return { error: result.error, status: result.status };
  const status = await createGatewayRefund({
    refundId: result.refundId, paymentId: result.paymentId, bookingId: input.bookingId,
    amount: result.amount, providerPaymentId: result.providerPaymentId,
  });
  return { refundStatus: status };
}

export function encryptDoctorNotes(notes: string) {
  return notes.trim() ? encryptPrivateValue(notes.trim()) : null;
}
