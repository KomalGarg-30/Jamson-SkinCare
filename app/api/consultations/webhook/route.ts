import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  consultationAuditLogs, consultationBookings, consultationPayments, consultationRefunds, webhookEvents,
} from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { notifyConsultation } from "@/lib/consultation-email";
import { settleConsultationPayment } from "@/lib/consultation-payments";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { razorpayClient, verifyWebhookSignature } from "@/lib/payment-service";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function paymentEntity(event: JsonRecord) {
  const payload = isRecord(event.payload) ? event.payload : null;
  const key = typeof event.event === "string" && event.event.startsWith("refund.")
    ? "refund" : event.event === "order.paid" ? "order" : "payment";
  const section = payload && isRecord(payload[key]) ? payload[key] : null;
  return section && isRecord(section.entity) ? section.entity : null;
}

export async function POST(request: Request) {
  try {
    const body = await request.text();
    const signature = request.headers.get("x-razorpay-signature");
    const eventId = request.headers.get("x-razorpay-event-id");
    if (!signature || !eventId || eventId.length > 160 || !verifyWebhookSignature(body, signature)) {
      return NextResponse.json({ error: "Invalid webhook signature." }, { status: 400 });
    }
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed) || typeof parsed.event !== "string") {
      return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
    }
    const eventType = parsed.event;
    const entity = paymentEntity(parsed);
    const [accepted] = await db.insert(webhookEvents).values({
      eventId, eventType, payload: entity ? {
        id: typeof entity.id === "string" ? entity.id : null,
        order_id: typeof entity.order_id === "string" ? entity.order_id : null,
        amount: typeof entity.amount === "number" ? entity.amount : null,
        status: typeof entity.status === "string" ? entity.status : null,
      } : null,
    }).onConflictDoNothing().returning({ eventId: webhookEvents.eventId });
    if (!accepted) {
      const [existing] = await db.select({ status: webhookEvents.status })
        .from(webhookEvents).where(eq(webhookEvents.eventId, eventId)).limit(1);
      if (existing?.status === "processed") return NextResponse.json({ received: true, duplicate: true });
    }

    if (eventType === "payment.captured" && entity &&
        typeof entity.order_id === "string" && typeof entity.id === "string" && typeof entity.amount === "number") {
      const settled = await settleConsultationPayment({
        providerOrderId: entity.order_id, providerPaymentId: entity.id, amount: entity.amount,
      });
      if (settled.state === "paid") notifyConsultation(settled.bookingId, "confirmed");
      if (settled.state === "not_found") {
        await db.update(webhookEvents).set({ status: "processed", processedAt: new Date() })
          .where(eq(webhookEvents.eventId, eventId));
        return NextResponse.json({ received: true, ignored: true });
      }
      if (settled.state === "amount_mismatch") {
        await db.insert(consultationAuditLogs).values({
          action: "payment_amount_mismatch",
          metadata: { providerOrderId: entity.order_id, providerPaymentId: entity.id, amount: entity.amount },
        });
      }
    } else if (eventType === "payment.failed" && entity && typeof entity.order_id === "string") {
      await db.update(consultationPayments).set({ status: "failed", updatedAt: new Date() })
        .where(and(
          eq(consultationPayments.providerOrderId, entity.order_id),
          inArray(consultationPayments.status, ["created", "pending"]),
        ));
    } else if (eventType.startsWith("refund.") && entity && typeof entity.id === "string") {
      const status = eventType === "refund.processed" ? "processed" : eventType === "refund.failed" ? "failed" : "pending";
      const notes = isRecord(entity.notes) ? entity.notes : null;
      const noteRefundId = notes && typeof notes.consultationRefundId === "string" ? notes.consultationRefundId : null;
      const processed = await db.transaction(async (tx) => {
        let [refund] = await tx.select().from(consultationRefunds)
          .where(eq(consultationRefunds.providerRefundId, entity.id as string)).for("update").limit(1);
        if (!refund && noteRefundId) {
          [refund] = await tx.select().from(consultationRefunds)
            .where(eq(consultationRefunds.id, noteRefundId)).for("update").limit(1);
        }
        if (!refund || refund.status === "processed") return null;
        if (typeof entity.amount === "number" && entity.amount !== refund.amount) {
          await tx.insert(consultationAuditLogs).values({
            bookingId: refund.bookingId, action: "refund_amount_mismatch",
            metadata: { refundId: refund.id, providerAmount: entity.amount, expectedAmount: refund.amount },
          });
          return null;
        }
        await tx.update(consultationRefunds).set({
          providerRefundId: entity.id as string, status, updatedAt: new Date(),
        }).where(eq(consultationRefunds.id, refund.id));
        if (status !== "processed") {
          if (status === "failed") {
            const [payment] = await tx.select().from(consultationPayments)
              .where(eq(consultationPayments.id, refund.paymentId)).for("update").limit(1);
            if (payment && (!refund.providerPaymentId || refund.providerPaymentId === payment.providerPaymentId)) {
              const [otherPending] = await tx.select({ id: consultationRefunds.id }).from(consultationRefunds)
                .where(and(
                  eq(consultationRefunds.paymentId, refund.paymentId),
                  inArray(consultationRefunds.status, ["pending", "requested"]),
                  payment.providerPaymentId
                    ? or(eq(consultationRefunds.providerPaymentId, payment.providerPaymentId), isNull(consultationRefunds.providerPaymentId))
                    : isNull(consultationRefunds.providerPaymentId),
                )).limit(1);
              if (!otherPending) {
                await tx.update(consultationPayments).set({ status: "paid", updatedAt: new Date() })
                  .where(eq(consultationPayments.id, refund.paymentId));
                await tx.update(consultationBookings).set({ paymentStatus: "paid", updatedAt: new Date() })
                  .where(eq(consultationBookings.id, refund.bookingId));
              }
            }
          }
          return null;
        }
        const [payment] = await tx.select().from(consultationPayments)
          .where(eq(consultationPayments.id, refund.paymentId)).for("update").limit(1);
        if (!payment) return null;
        if (refund.providerPaymentId && refund.providerPaymentId !== payment.providerPaymentId) {
          await tx.insert(consultationAuditLogs).values({
            bookingId: refund.bookingId, action: "duplicate_payment_refund_processed",
            metadata: { refundId: refund.id, amount: refund.amount },
          });
          return refund.bookingId;
        }
        const refundedAmount = payment.refundedAmount + refund.amount;
        await tx.update(consultationPayments).set({
          refundedAmount,
          status: refundedAmount >= payment.amount ? "refunded" : "paid",
          updatedAt: new Date(),
        }).where(eq(consultationPayments.id, payment.id));
        await tx.update(consultationBookings).set({
          paymentStatus: refundedAmount >= payment.amount ? "refunded" : "paid",
          updatedAt: new Date(),
        }).where(eq(consultationBookings.id, refund.bookingId));
        await tx.insert(consultationAuditLogs).values({
          bookingId: refund.bookingId, action: "refund_processed",
          metadata: { refundId: refund.id, amount: refund.amount },
        });
        return refund.bookingId;
      });
      if (processed) notifyConsultation(processed, "refunded");
    } else if (eventType === "order.paid" && entity && typeof entity.id === "string") {
      const payments = await razorpayClient().orders.fetchPayments(entity.id) as {
        items?: Array<{ id?: string; amount?: number; currency?: string; status?: string }>;
      };
      const captured = payments.items?.find((item) => item.status === "captured");
      if (captured?.id && captured.amount && captured.currency === getEnv().CURRENCY) {
        const settled = await settleConsultationPayment({
          providerOrderId: entity.id, providerPaymentId: captured.id, amount: captured.amount,
        });
        if (settled.state === "paid") notifyConsultation(settled.bookingId, "confirmed");
      }
    }
    await db.update(webhookEvents).set({ status: "processed", processedAt: new Date() })
      .where(eq(webhookEvents.eventId, eventId));
    return NextResponse.json({ received: true });
  } catch (error) {
    return errorResponse(error);
  }
}
