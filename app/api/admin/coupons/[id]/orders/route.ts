import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { couponRedemptions, orderItems, orders, payments, refunds, returns, users } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    const ordersForCoupon = await db.select({
      orderId: orders.id,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      paymentMethod: orders.paymentMethod,
      subtotal: orders.subtotal,
      discount: orders.discount,
      shipping: orders.shipping,
      tax: orders.tax,
      total: orders.total,
      createdAt: orders.createdAt,
      customerName: users.name,
      customerEmail: users.email,
      customerPhone: users.phone,
      shippingAddress: orders.shippingAddress,
      redemptionStatus: couponRedemptions.status,
      discountAmount: couponRedemptions.discountAmount,
    }).from(couponRedemptions).innerJoin(orders, eq(orders.id, couponRedemptions.orderId))
      .innerJoin(users, eq(users.id, orders.userId))
      .where(eq(couponRedemptions.couponId, id)).orderBy(desc(orders.createdAt)).limit(1000);
    if (!ordersForCoupon.length) return NextResponse.json({ orders: [] });
    const ids = ordersForCoupon.map((order) => order.orderId);
    const [items, onlineRefundStats, manualRefundStats] = await Promise.all([
      db.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
      db.select({
        orderId: payments.orderId,
        refundAmount: sql<number>`COALESCE(sum(${refunds.amount}), 0)::int`,
      }).from(payments).innerJoin(refunds, eq(refunds.paymentId, payments.id))
        .where(and(inArray(payments.orderId, ids), eq(refunds.status, "processed")))
        .groupBy(payments.orderId),
      db.select({
        orderId: returns.orderId,
        refundAmount: sql<number>`COALESCE(sum(${returns.refundAmount}), 0)::int`,
      }).from(returns).innerJoin(orders, eq(orders.id, returns.orderId))
        .where(and(inArray(returns.orderId, ids), eq(returns.status, "refunded"), eq(orders.paymentMethod, "cod")))
        .groupBy(returns.orderId),
    ]);
    const itemMap = new Map<string, typeof items>();
    for (const item of items) itemMap.set(item.orderId, [...(itemMap.get(item.orderId) ?? []), item]);
    const refundMap = new Map<string, number>();
    for (const refund of [...onlineRefundStats, ...manualRefundStats]) {
      refundMap.set(refund.orderId, (refundMap.get(refund.orderId) ?? 0) + refund.refundAmount);
    }
    return NextResponse.json({
      orders: ordersForCoupon.map((order) => ({
        ...order,
        refunded: refundMap.get(order.orderId) ?? 0,
        items: itemMap.get(order.orderId) ?? [],
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
