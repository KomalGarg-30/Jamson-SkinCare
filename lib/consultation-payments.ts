import { and, eq, gt, lt, ne, or } from "drizzle-orm";
import {
  consultationAuditLogs, consultationBookings, consultationPayments,
  consultationRefunds, doctors,
} from "@/db/schema";
import { db } from "@/lib/db";
import { razorpayClient } from "@/lib/payment-service";
import { consultationSettlementAction } from "@/lib/consultations";

export async function settleConsultationPayment(input: {
  providerOrderId: string;
  providerPaymentId: string;
  amount: number;
}) {
  const result = await db.transaction(async (tx) => {
    const [paymentReference] = await tx.select({
      id: consultationPayments.id, bookingId: consultationPayments.bookingId,
    }).from(consultationPayments)
      .where(eq(consultationPayments.providerOrderId, input.providerOrderId)).limit(1);
    if (!paymentReference) return { state: "not_found" as const };
    const [booking] = await tx.select().from(consultationBookings)
      .where(eq(consultationBookings.id, paymentReference.bookingId)).for("update").limit(1);
    if (!booking) return { state: "not_found" as const };
    const [payment] = await tx.select().from(consultationPayments)
      .where(and(
        eq(consultationPayments.id, paymentReference.id),
        eq(consultationPayments.providerOrderId, input.providerOrderId),
      )).for("update").limit(1);
    if (!payment) return { state: "not_found" as const };
    if (payment.amount !== input.amount) return { state: "amount_mismatch" as const };
    if (payment.status === "paid" || payment.status === "refund_pending" || payment.status === "refunded") {
      if (!payment.providerPaymentId || payment.providerPaymentId === input.providerPaymentId) {
        return { state: "already_processed" as const };
      }
      const [existingRefund] = await tx.select({ id: consultationRefunds.id }).from(consultationRefunds)
        .where(eq(consultationRefunds.providerPaymentId, input.providerPaymentId)).limit(1);
      if (existingRefund) return { state: "already_processed" as const };
      const [refund] = await tx.insert(consultationRefunds).values({
        paymentId: payment.id, bookingId: booking.id, providerPaymentId: input.providerPaymentId,
        amount: input.amount, status: "requested",
        reason: "Duplicate captured payment for an already settled consultation.",
      }).returning();
      await tx.insert(consultationAuditLogs).values({
        bookingId: booking.id, action: "duplicate_payment_refund_requested",
        metadata: { paymentId: payment.id, refundId: refund.id },
      });
      return {
        state: "duplicate_refund" as const, refundId: refund.id, paymentId: payment.id,
        bookingId: booking.id, paymentAmount: input.amount, providerPaymentId: input.providerPaymentId,
      };
    }

    await tx.select({ id: doctors.id }).from(doctors)
      .where(eq(doctors.id, booking.doctorId)).for("update").limit(1);
    const now = new Date();
    const dayStart = new Date(booking.startsAt);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
    const [overlap] = await tx.select({ id: consultationBookings.id }).from(consultationBookings)
      .where(and(
        eq(consultationBookings.doctorId, booking.doctorId),
        ne(consultationBookings.id, booking.id),
        lt(consultationBookings.startsAt, dayEnd),
        gt(consultationBookings.endsAt, dayStart),
        or(eq(consultationBookings.status, "confirmed"), and(
          eq(consultationBookings.status, "pending_payment"),
          gt(consultationBookings.holdExpiresAt, now),
        )),
      )).limit(1);

    if (consultationSettlementAction({
      bookingStatus: booking.status, holdExpiresAt: booking.holdExpiresAt, hasConflict: Boolean(overlap), now,
    }) === "refund") {
      if (payment.status === "refund_pending" || payment.status === "refunded") return { state: "already_processed" as const };
      const [refund] = await tx.insert(consultationRefunds).values({
        paymentId: payment.id, bookingId: booking.id, amount: payment.amount,
        providerPaymentId: input.providerPaymentId,
        status: "requested", reason: "Late payment after appointment slot hold expired.",
      }).returning();
      await tx.update(consultationPayments).set({
        providerPaymentId: input.providerPaymentId, status: "refund_pending", updatedAt: now,
      }).where(eq(consultationPayments.id, payment.id));
      await tx.update(consultationBookings).set({
        status: "cancelled", paymentStatus: "refund_pending", holdExpiresAt: null, canceledAt: now, updatedAt: now,
      }).where(eq(consultationBookings.id, booking.id));
      await tx.insert(consultationAuditLogs).values({
        bookingId: booking.id, action: "late_payment_refund_requested",
        metadata: { paymentId: payment.id, refundId: refund.id },
      });
      return { state: "refund" as const, refundId: refund.id, paymentId: payment.id, bookingId: booking.id, paymentAmount: payment.amount, providerPaymentId: input.providerPaymentId };
    }

    await tx.update(consultationPayments).set({
      providerPaymentId: input.providerPaymentId, status: "paid", updatedAt: now,
    }).where(eq(consultationPayments.id, payment.id));
    await tx.update(consultationBookings).set({
      status: "confirmed", paymentStatus: "paid", holdExpiresAt: null,
      calendarSyncPending: true, calendarSyncStartedAt: null, updatedAt: now,
    }).where(eq(consultationBookings.id, booking.id));
    await tx.insert(consultationAuditLogs).values({
      bookingId: booking.id, action: "payment_confirmed", metadata: { paymentId: payment.id },
    });
    return { state: "paid" as const, bookingId: booking.id };
  });

  if (result.state !== "refund" && result.state !== "duplicate_refund") return result;
  try {
    const gatewayRefund = await razorpayClient().payments.refund(result.providerPaymentId, {
      amount: result.paymentAmount,
      notes: { consultationRefundId: result.refundId, bookingId: result.bookingId },
    });
    await db.update(consultationRefunds).set({
      providerRefundId: gatewayRefund.id, status: "pending", updatedAt: new Date(),
    }).where(eq(consultationRefunds.id, result.refundId));
    return { state: result.state };
  } catch {
    await db.transaction(async (tx) => {
      await tx.update(consultationRefunds).set({ status: "failed", updatedAt: new Date() })
        .where(eq(consultationRefunds.id, result.refundId));
      if (result.state === "refund") {
        await tx.update(consultationPayments).set({ status: "paid", updatedAt: new Date() })
          .where(eq(consultationPayments.id, result.paymentId));
        await tx.update(consultationBookings).set({ paymentStatus: "paid", updatedAt: new Date() })
          .where(eq(consultationBookings.id, result.bookingId));
      }
      await tx.insert(consultationAuditLogs).values({
        bookingId: result.bookingId, action: "refund_gateway_failed",
        metadata: { refundId: result.refundId },
      });
    });
    return { state: result.state === "refund" ? "refund_failed" as const : "duplicate_refund_failed" as const };
  }
}
