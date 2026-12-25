import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationAuditLogs, consultationBookings, consultationPayments } from "@/db/schema";
import { authorized } from "@/app/api/cron/cleanup/route";
import { notifyConsultation } from "@/lib/consultation-email";
import { syncDoctorCalendarForBooking } from "@/lib/google-calendar";
import { settleConsultationPayment } from "@/lib/consultation-payments";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { razorpayClient } from "@/lib/payment-service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const now = new Date();
    const expired = await db.select({
      bookingId: consultationBookings.id, paymentId: consultationPayments.id,
      providerOrderId: consultationPayments.providerOrderId, amount: consultationPayments.amount,
    }).from(consultationBookings).leftJoin(consultationPayments, eq(consultationPayments.bookingId, consultationBookings.id))
      .where(and(
        eq(consultationBookings.status, "pending_payment"),
        lt(consultationBookings.holdExpiresAt, now),
        isNotNull(consultationBookings.holdExpiresAt),
      )).limit(100);
    let released = 0;
    for (const booking of expired) {
      if (booking.providerOrderId && booking.amount) {
        const gateway = await razorpayClient().orders.fetchPayments(booking.providerOrderId) as {
          items?: Array<{ id?: string; amount?: number; currency?: string; status?: string }>;
        };
        const captured = gateway.items?.find((payment) => payment.status === "captured" || payment.status === "authorized");
        if (captured?.id && captured.amount === booking.amount && captured.currency === getEnv().CURRENCY) {
          if (captured.status === "authorized") {
            await razorpayClient().payments.capture(captured.id, booking.amount, getEnv().CURRENCY);
          }
          await settleConsultationPayment({
            providerOrderId: booking.providerOrderId, providerPaymentId: captured.id, amount: booking.amount,
          });
          continue;
        }
      }
      const didExpire = await db.transaction(async (tx) => {
        const [cancelled] = await tx.update(consultationBookings).set({
          status: "cancelled", paymentStatus: "expired", holdExpiresAt: null,
          canceledAt: now, updatedAt: now,
        }).where(and(
          eq(consultationBookings.id, booking.bookingId),
          eq(consultationBookings.status, "pending_payment"),
          lt(consultationBookings.holdExpiresAt, now),
        )).returning({ id: consultationBookings.id });
        if (!cancelled) return false;
        if (booking.paymentId) {
          await tx.update(consultationPayments).set({ status: "expired", updatedAt: now })
            .where(and(eq(consultationPayments.id, booking.paymentId), eq(consultationPayments.status, "pending")));
        }
        await tx.insert(consultationAuditLogs).values({
          bookingId: booking.bookingId, action: "payment_hold_expired",
        });
        return true;
      });
      if (didExpire) released += 1;
    }

    const reminderWindows = [
      { column: consultationBookings.reminder24SentAt, from: new Date(now.getTime() + 23.75 * 3_600_000), to: new Date(now.getTime() + 24.25 * 3_600_000) },
      { column: consultationBookings.reminder1SentAt, from: new Date(now.getTime() + 45 * 60_000), to: new Date(now.getTime() + 75 * 60_000) },
    ] as const;
    let reminders = 0;
    for (const window of reminderWindows) {
      const pending = await db.select({ id: consultationBookings.id }).from(consultationBookings)
        .where(and(
          eq(consultationBookings.status, "confirmed"),
          gt(consultationBookings.startsAt, now),
          gte(consultationBookings.startsAt, window.from),
          lte(consultationBookings.startsAt, window.to),
          isNull(window.column),
        )).limit(100);
      for (const booking of pending) {
        const [marked] = await db.update(consultationBookings).set({
          [window.column === consultationBookings.reminder24SentAt ? "reminder24SentAt" : "reminder1SentAt"]: now,
          updatedAt: now,
        }).where(and(eq(consultationBookings.id, booking.id), isNull(window.column)))
          .returning({ id: consultationBookings.id });
        if (marked) {
          notifyConsultation(booking.id, "reminder");
          reminders += 1;
        }
      }
    }
    const calendarPending = await db.select({ id: consultationBookings.id })
      .from(consultationBookings).where(and(
        eq(consultationBookings.calendarSyncPending, true),
        inArray(consultationBookings.status, ["confirmed", "cancelled"]),
      )).orderBy(consultationBookings.updatedAt).limit(1);
    let calendarSynced = 0;
    let calendarFailed = 0;
    for (const booking of calendarPending) {
      const result = await syncDoctorCalendarForBooking(booking.id);
      if (result === "synced") calendarSynced += 1;
      if (result === "failed") calendarFailed += 1;
    }
    return NextResponse.json({ status: "ok", released, reminders, calendarSynced, calendarFailed });
  } catch (error) {
    console.error("Consultation scheduling task failed.", { name: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "Consultation scheduling could not be completed." }, { status: 500 });
  }
}
