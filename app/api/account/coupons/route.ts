import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { couponAssignments, couponEvents, couponRedemptions, coupons, orderItems, orders, payments, refunds, returns } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { getCouponStatus, parseIstDateTime, type CouponRule } from "@/lib/coupon-policy";

function dateConditions(params: URLSearchParams) {
  const from = params.get("from");
  const to = params.get("to");
  if ((from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) {
    throw new Error("Use YYYY-MM-DD for date filters.");
  }
  const conditions = [];
  if (from) conditions.push(gte(couponRedemptions.createdAt, parseIstDateTime(`${from}T00:00`)));
  if (to) {
    const tomorrow = new Date(`${to}T00:00:00.000Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    conditions.push(lt(couponRedemptions.createdAt, parseIstDateTime(`${tomorrow.toISOString().slice(0, 10)}T00:00`)));
  }
  return conditions;
}

function toRule(coupon: typeof coupons.$inferSelect): CouponRule {
  return {
    code: coupon.code, kind: coupon.kind, type: coupon.type, value: coupon.value,
    maxDiscount: coupon.maxDiscount, startsAt: coupon.startsAt, expiresAt: coupon.expiresAt,
    minOrder: coupon.minOrder, maxUses: coupon.maxUses, maxUsesPerCustomer: coupon.maxUsesPerCustomer,
    isActive: coupon.isActive, archivedAt: coupon.archivedAt,
  };
}

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const assigned = await db.select({ coupon: coupons })
      .from(couponAssignments).innerJoin(coupons, eq(coupons.id, couponAssignments.couponId))
      .where(and(
        eq(couponAssignments.userId, user.id),
        isNull(couponAssignments.removedAt),
      )).orderBy(desc(coupons.createdAt));
    if (!assigned.length) return NextResponse.json({ coupons: [], summary: { uses: 0, itemsSold: 0, grossSales: 0, discountGiven: 0, refunds: 0, netSales: 0 }, history: [] });
    const rows = assigned.map((item) => item.coupon);
    const ids = rows.map((coupon) => coupon.id);
    const ownerCondition = or(
      eq(couponRedemptions.ownerUserId, user.id),
      and(isNull(couponRedemptions.ownerUserId), eq(couponRedemptions.ownerEmail, user.email)),
    );
    const redemptionConditions = [
      inArray(couponRedemptions.couponId, ids),
      ownerCondition,
      ...dateConditions(params),
    ];
    const [stats, items, onlineRefunds, manualRefunds, history] = await Promise.all([
      db.select({
        couponId: couponRedemptions.couponId,
        uses: sql<number>`count(*) FILTER (WHERE ${couponRedemptions.status} = 'redeemed')::int`,
        grossSales: sql<number>`COALESCE(sum(${orders.subtotal}) FILTER (WHERE ${couponRedemptions.status} = 'redeemed'), 0)::int`,
        discountGiven: sql<number>`COALESCE(sum(${couponRedemptions.discountAmount}) FILTER (WHERE ${couponRedemptions.status} = 'redeemed'), 0)::int`,
      }).from(couponRedemptions).leftJoin(orders, eq(orders.id, couponRedemptions.orderId))
        .where(and(...redemptionConditions)).groupBy(couponRedemptions.couponId),
      db.select({
        couponId: couponRedemptions.couponId,
        itemsSold: sql<number>`COALESCE(sum(${orderItems.quantity}), 0)::int`,
      }).from(couponRedemptions).innerJoin(orderItems, eq(orderItems.orderId, couponRedemptions.orderId))
        .where(and(...redemptionConditions, eq(couponRedemptions.status, "redeemed")))
        .groupBy(couponRedemptions.couponId),
      db.select({
        couponId: couponRedemptions.couponId,
        refunds: sql<number>`COALESCE(sum(${refunds.amount}), 0)::int`,
      }).from(couponRedemptions).innerJoin(payments, eq(payments.orderId, couponRedemptions.orderId))
        .innerJoin(refunds, eq(refunds.paymentId, payments.id))
        .where(and(...redemptionConditions, eq(couponRedemptions.status, "redeemed"), eq(refunds.status, "processed")))
        .groupBy(couponRedemptions.couponId),
      db.select({
        couponId: couponRedemptions.couponId,
        refunds: sql<number>`COALESCE(sum(${returns.refundAmount}), 0)::int`,
      }).from(couponRedemptions).innerJoin(orders, eq(orders.id, couponRedemptions.orderId))
        .innerJoin(returns, eq(returns.orderId, couponRedemptions.orderId))
        .where(and(...redemptionConditions, eq(couponRedemptions.status, "redeemed"), eq(orders.paymentMethod, "cod"), eq(returns.status, "refunded")))
        .groupBy(couponRedemptions.couponId),
      db.select({
        id: couponEvents.id,
        couponId: couponEvents.couponId,
        eventType: couponEvents.eventType,
        createdAt: couponEvents.createdAt,
      }).from(couponEvents).where(and(
        inArray(couponEvents.couponId, ids),
        inArray(couponEvents.eventType, ["created", "edited", "assigned", "reassigned", "linked", "emailed", "applied", "redeemed", "cancelled", "refunded", "paused", "expired", "archived"]),
      )).orderBy(desc(couponEvents.createdAt)).limit(200),
    ]);

    const statsByCoupon = new Map(stats.map((item) => [item.couponId, item]));
    const itemsByCoupon = new Map(items.map((item) => [item.couponId, item.itemsSold]));
    const refundsByCoupon = new Map<string, number>();
    for (const item of [...onlineRefunds, ...manualRefunds]) {
      refundsByCoupon.set(item.couponId, (refundsByCoupon.get(item.couponId) ?? 0) + item.refunds);
    }
    const now = new Date();
    const ownedCoupons = rows.map((coupon) => {
      const current = statsByCoupon.get(coupon.id);
      const refundAmount = refundsByCoupon.get(coupon.id) ?? 0;
      const grossSales = current?.grossSales ?? 0;
      const discountGiven = current?.discountGiven ?? 0;
      return {
        id: coupon.id,
        code: coupon.code,
        kind: coupon.kind,
        type: coupon.type,
        value: coupon.value,
        maxDiscount: coupon.maxDiscount,
        startsAt: coupon.startsAt,
        expiresAt: coupon.expiresAt,
        minOrder: coupon.minOrder,
        maxUses: coupon.maxUses,
        maxUsesPerCustomer: coupon.maxUsesPerCustomer,
        usedCount: coupon.usedCount,
        isActive: coupon.isActive,
        archivedAt: coupon.archivedAt,
        status: coupon.archivedAt ? "archived" : getCouponStatus(toRule(coupon), { total: coupon.usedCount, customer: 0 }, now),
        stats: {
          uses: current?.uses ?? 0,
          itemsSold: itemsByCoupon.get(coupon.id) ?? 0,
          grossSales,
          discountGiven,
          refunds: refundAmount,
          netSales: Math.max(0, grossSales - discountGiven - refundAmount),
        },
      };
    });
    const summary = ownedCoupons.reduce((total, coupon) => ({
      uses: total.uses + coupon.stats.uses,
      itemsSold: total.itemsSold + coupon.stats.itemsSold,
      grossSales: total.grossSales + coupon.stats.grossSales,
      discountGiven: total.discountGiven + coupon.stats.discountGiven,
      refunds: total.refunds + coupon.stats.refunds,
      netSales: total.netSales + coupon.stats.netSales,
    }), { uses: 0, itemsSold: 0, grossSales: 0, discountGiven: 0, refunds: 0, netSales: 0 });
    return NextResponse.json({ coupons: ownedCoupons, summary, history });
  } catch (error) {
    return errorResponse(error);
  }
}
