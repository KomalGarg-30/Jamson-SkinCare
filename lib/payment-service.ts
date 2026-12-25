import { createHmac, timingSafeEqual } from "node:crypto";
import Razorpay from "razorpay";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { cartItems, couponEvents, couponRedemptions, coupons, orderItems, orders, payments, products } from "@/db/schema";
import * as schema from "@/db/schema";
import { db } from "@/lib/db";
import { getEnv, requireEnv } from "@/lib/env";

export type PaymentSource = "verify" | "webhook" | "reconciliation";

type PaymentTransaction = PgTransaction<PgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export function razorpayClient() {
  return new Razorpay({
    key_id: requireEnv("RAZORPAY_KEY_ID"),
    key_secret: requireEnv("RAZORPAY_KEY_SECRET"),
  });
}

export function safeCompareHex(receivedValue: string, expected: Buffer) {
  if (!/^[a-f0-9]+$/i.test(receivedValue)) return false;
  const received = Buffer.from(receivedValue, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export function verifyPaymentSignature(orderId: string, paymentId: string, signature: string) {
  const expected = createHmac("sha256", requireEnv("RAZORPAY_KEY_SECRET"))
    .update(`${orderId}|${paymentId}`)
    .digest();
  return safeCompareHex(signature, expected);
}

export function verifyWebhookSignature(body: string, signature: string) {
  const expected = createHmac("sha256", requireEnv("RAZORPAY_WEBHOOK_SECRET")).update(body).digest();
  return safeCompareHex(signature, expected);
}

export async function finalizeReservedStock(tx: PaymentTransaction, orderId: string) {
  const items = await tx.select({ productId: orderItems.productId, quantity: orderItems.quantity })
    .from(orderItems).where(eq(orderItems.orderId, orderId));
  for (const item of items) {
    if (!item.productId) continue;
    const [updated] = await tx.update(products).set({
      stock: sql`${products.stock} - ${item.quantity}`,
      reservedStock: sql`${products.reservedStock} - ${item.quantity}`,
      updatedAt: new Date(),
    }).where(and(
      eq(products.id, item.productId),
      sql`${products.stock} >= ${item.quantity}`,
      sql`${products.reservedStock} >= ${item.quantity}`,
    )).returning({ id: products.id });
    if (!updated) throw new Error("Reserved stock is no longer available.");
  }
}

export async function removePurchasedItemsFromCart(tx: PaymentTransaction, orderId: string, userId: string) {
  const purchasedItems = await tx.select({ productId: orderItems.productId, quantity: orderItems.quantity })
    .from(orderItems).where(eq(orderItems.orderId, orderId));
  for (const item of purchasedItems) {
    if (!item.productId) continue;
    const [remaining] = await tx.update(cartItems).set({
      quantity: sql`${cartItems.quantity} - ${item.quantity}`,
      updatedAt: new Date(),
    }).where(and(
      eq(cartItems.userId, userId),
      eq(cartItems.productId, item.productId),
      sql`${cartItems.quantity} > ${item.quantity}`,
    )).returning({ id: cartItems.id });
    if (!remaining) {
      await tx.delete(cartItems).where(and(eq(cartItems.userId, userId), eq(cartItems.productId, item.productId)));
    }
  }
}

export async function releaseReservedStock(tx: PaymentTransaction, orderId: string) {
  const items = await tx.select({ productId: orderItems.productId, quantity: orderItems.quantity })
    .from(orderItems).where(eq(orderItems.orderId, orderId));
  for (const item of items) {
    if (item.productId) {
      await tx.update(products).set({
        reservedStock: sql`GREATEST(${products.reservedStock} - ${item.quantity}, 0)`,
        updatedAt: new Date(),
      }).where(eq(products.id, item.productId));
    }
  }
}

export async function releaseCouponReservation(
  tx: PaymentTransaction,
  orderId: string,
  reason: string,
  actorUserId?: string,
) {
  const now = new Date();
  const [order] = await tx.select({ paymentStatus: orders.paymentStatus })
    .from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order || ["paid", "collected", "refunded"].includes(order.paymentStatus)) return false;
  const [redemption] = await tx.update(couponRedemptions).set({
    status: "released",
    releasedAt: now,
    updatedAt: now,
  }).where(and(
    eq(couponRedemptions.orderId, orderId),
    inArray(couponRedemptions.status, ["reserved", "redeemed"]),
  )).returning({
    couponId: couponRedemptions.couponId,
    code: couponRedemptions.code,
  });
  if (!redemption) return false;

  await tx.update(coupons).set({
    usedCount: sql`GREATEST(${coupons.usedCount} - 1, 0)`,
    updatedAt: now,
  }).where(eq(coupons.id, redemption.couponId));
  await tx.insert(couponEvents).values({
    couponId: redemption.couponId,
    couponCode: redemption.code,
    eventType: "cancelled",
    actorType: actorUserId ? "admin" : "system",
    actorUserId: actorUserId ?? null,
    orderId,
    reason,
  });
  return true;
}

export async function recordCouponRefund(
  tx: PaymentTransaction,
  orderId: string,
  amount: number,
  actorUserId?: string,
  returnId?: string,
) {
  const [redemption] = await tx.select({
    couponId: couponRedemptions.couponId,
    code: couponRedemptions.code,
  }).from(couponRedemptions).where(eq(couponRedemptions.orderId, orderId)).limit(1);
  if (!redemption) return false;
  await tx.insert(couponEvents).values({
    couponId: redemption.couponId,
    couponCode: redemption.code,
    eventType: "refunded",
    actorType: actorUserId ? "admin" : "system",
    actorUserId: actorUserId ?? null,
    orderId,
    reason: "Coupon order refund processed.",
    metadata: { amount, returnId: returnId ?? null },
  });
  return true;
}

export async function markOrderPaid(input: {
  providerOrderId: string;
  providerPaymentId: string;
  signature?: string | null;
  method?: string | null;
  source: PaymentSource;
  expectedUserId?: string;
}) {
  return db.transaction(async (tx) => {
    const [record] = await tx.select({
      order: orders,
      payment: payments,
    }).from(payments).innerJoin(orders, eq(payments.orderId, orders.id))
      .where(and(
        eq(payments.providerOrderId, input.providerOrderId),
        input.expectedUserId ? eq(orders.userId, input.expectedUserId) : sql`true`,
      )).limit(1);
    if (!record) return { state: "not_found" as const };
    if (record.order.paymentStatus === "paid" || record.payment.status === "paid") {
      return { state: "already_paid" as const, orderId: record.order.id, userId: record.order.userId };
    }
    if (record.order.status === "cancelled" || record.payment.status === "expired") {
      return { state: "not_payable" as const };
    }
    await finalizeReservedStock(tx, record.order.id);
    const now = new Date();
    const [redemption] = await tx.update(couponRedemptions).set({
      status: "redeemed",
      redeemedAt: now,
      updatedAt: now,
    }).where(and(
      eq(couponRedemptions.orderId, record.order.id),
      eq(couponRedemptions.status, "reserved"),
    )).returning({
      couponId: couponRedemptions.couponId,
      code: couponRedemptions.code,
    });
    if (redemption) {
      await tx.insert(couponEvents).values({
        couponId: redemption.couponId,
        couponCode: redemption.code,
        eventType: "redeemed",
        actorType: "system",
        orderId: record.order.id,
      });
    }
    await tx.update(orders).set({
      paymentStatus: "paid",
      status: "confirmed",
      reservedUntil: null,
      updatedAt: new Date(),
    }).where(and(eq(orders.id, record.order.id), sql`${orders.paymentStatus} <> 'paid'`));
    await tx.update(payments).set({
      providerPaymentId: input.providerPaymentId,
      providerPaymentMethod: input.method ?? null,
      signature: input.signature ?? null,
      status: "paid",
      updatedAt: new Date(),
    }).where(and(eq(payments.id, record.payment.id), sql`${payments.status} <> 'paid'`));
    await removePurchasedItemsFromCart(tx, record.order.id, record.order.userId);
    return { state: "paid" as const, orderId: record.order.id, userId: record.order.userId };
  });
}

export function paymentAmountInPaise(amount: number) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Invalid payment amount.");
  return amount;
}

export function paymentExpiryDate() {
  return new Date(Date.now() + getEnv().PAYMENT_PENDING_EXPIRY_MINUTES * 60_000);
}

export async function reconcilePendingOrder(orderId: string, userId: string) {
  const [record] = await db.select({
    order: orders,
    payment: payments,
  }).from(orders).innerJoin(payments, eq(payments.orderId, orders.id))
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId), eq(orders.status, "pending_payment")))
    .limit(1);
  if (!record?.payment.providerOrderId) return "not_pending" as const;

  const gatewayPayments = await razorpayClient().orders.fetchPayments(record.payment.providerOrderId) as {
    items?: Array<{ id?: string; amount?: number; currency?: string; status?: string; method?: string }>;
  };
  const paid = gatewayPayments.items?.find((payment) => payment.status === "captured");
  if (paid?.id && paid.amount === record.payment.amount && paid.currency === getEnv().CURRENCY) {
    return (await markOrderPaid({
      providerOrderId: record.payment.providerOrderId,
      providerPaymentId: paid.id,
      method: paid.method,
      source: "reconciliation",
      expectedUserId: userId,
    })).state;
  }

  if (!record.order.reservedUntil || record.order.reservedUntil > new Date()) {
    return "still_pending" as const;
  }
  return db.transaction(async (tx) => {
    const [cancelled] = await tx.update(orders).set({
      status: "cancelled",
      paymentStatus: "expired",
      reservedUntil: null,
      updatedAt: new Date(),
    }).where(and(eq(orders.id, orderId), eq(orders.userId, userId), eq(orders.status, "pending_payment")))
      .returning({ id: orders.id });
    if (!cancelled) return "already_processed" as const;
    await releaseReservedStock(tx, orderId);
    await releaseCouponReservation(tx, orderId, "Unpaid order reservation expired.");
    await tx.update(payments).set({ status: "expired", updatedAt: new Date() }).where(eq(payments.id, record.payment.id));
    return "expired" as const;
  });
}
