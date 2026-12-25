import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { couponEvents, coupons, users } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await context.params;
    const [coupon] = await db.select({ id: coupons.id }).from(coupons).where(eq(coupons.id, id)).limit(1);
    if (!coupon) return NextResponse.json({ error: "Coupon not found." }, { status: 404 });
    const events = await db.select({
      id: couponEvents.id,
      eventType: couponEvents.eventType,
      actorType: couponEvents.actorType,
      actorEmail: couponEvents.actorEmail,
      actorName: users.name,
      targetUserId: couponEvents.targetUserId,
      orderId: couponEvents.orderId,
      attemptedCode: couponEvents.attemptedCode,
      reason: couponEvents.reason,
      oldValue: couponEvents.oldValue,
      newValue: couponEvents.newValue,
      metadata: couponEvents.metadata,
      createdAt: couponEvents.createdAt,
    }).from(couponEvents).leftJoin(users, eq(users.id, couponEvents.actorUserId))
      .where(eq(couponEvents.couponId, coupon.id)).orderBy(desc(couponEvents.createdAt)).limit(500);
    return NextResponse.json({ events });
  } catch (error) {
    return errorResponse(error);
  }
}
