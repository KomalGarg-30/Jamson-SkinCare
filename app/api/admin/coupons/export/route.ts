import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { NextResponse } from "next/server";
import { couponRedemptions, coupons, orderItems, orders, payments, refunds, returns } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { parseIstDateTime } from "@/lib/coupon-policy";

function csvCell(value: string | number | null) {
  const text = value === null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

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

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    const rows = await db.select({
      couponId: couponRedemptions.couponId,
      code: couponRedemptions.code,
      ownerEmail: couponRedemptions.ownerEmail,
      orderId: orders.id,
      createdAt: orders.createdAt,
      orderSubtotal: orders.subtotal,
      discount: couponRedemptions.discountAmount,
      status: couponRedemptions.status,
    }).from(couponRedemptions).innerJoin(orders, eq(orders.id, couponRedemptions.orderId))
      .where(and(...dateConditions(params))).orderBy(orders.createdAt);
    if (!rows.length) {
      return new NextResponse("Coupon,Influencer Email,Order ID,Date (IST),Redemption Status,Items Sold,Gross Sales (paise),Discount (paise),Refunds (paise),Net Sales (paise)\r\n", {
        headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=decotrin-coupons.csv" },
      });
    }
    const orderIds = rows.map((row) => row.orderId);
    const [itemRows, onlineRefundRows, manualRefundRows, couponKinds] = await Promise.all([
      db.select({
        orderId: orderItems.orderId,
        itemsSold: orderItems.quantity,
      }).from(orderItems).where(inArray(orderItems.orderId, orderIds)),
      db.select({
        orderId: payments.orderId,
        refunded: refunds.amount,
      }).from(payments).innerJoin(refunds, eq(refunds.paymentId, payments.id))
        .where(and(inArray(payments.orderId, orderIds), eq(refunds.status, "processed"))),
      db.select({
        orderId: returns.orderId,
        refunded: returns.refundAmount,
      }).from(returns).innerJoin(orders, eq(orders.id, returns.orderId))
        .where(and(inArray(returns.orderId, orderIds), eq(returns.status, "refunded"), eq(orders.paymentMethod, "cod"))),
      db.select({ couponId: coupons.id, kind: coupons.kind }).from(coupons)
        .where(inArray(coupons.id, [...new Set(rows.map((row) => row.couponId))])),
    ]);
    const itemMap = new Map<string, number>();
    for (const item of itemRows) itemMap.set(item.orderId, (itemMap.get(item.orderId) ?? 0) + item.itemsSold);
    const refundMap = new Map<string, number>();
    for (const refund of [...onlineRefundRows, ...manualRefundRows]) {
      refundMap.set(refund.orderId, (refundMap.get(refund.orderId) ?? 0) + refund.refunded);
    }
    const couponMap = new Map(couponKinds.map((item) => [item.couponId, item.kind]));
    const header = ["Coupon", "Type", "Influencer Email", "Order ID", "Date (IST)", "Redemption Status", "Items Sold", "Gross Sales (paise)", "Discount (paise)", "Refunds (paise)", "Net Sales (paise)"];
    const lines = [header, ...rows.map((row) => {
      const kind = couponMap.get(row.couponId);
      const refunded = refundMap.get(row.orderId) ?? 0;
      const redeemed = row.status === "redeemed";
      const gross = redeemed ? row.orderSubtotal : 0;
      const discount = redeemed ? row.discount : 0;
      return [
        row.code,
        kind ?? "",
        row.ownerEmail,
        row.orderId,
        new Intl.DateTimeFormat("en-IN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(row.createdAt),
        row.status,
        itemMap.get(row.orderId) ?? 0,
        gross,
        discount,
        refunded,
        Math.max(0, gross - discount - refunded),
      ].map(csvCell);
    })].map((row) => Array.isArray(row) ? row.join(",") : row).join("\r\n");
    return new NextResponse(`${lines}\r\n`, {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=decotrin-coupons.csv" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
