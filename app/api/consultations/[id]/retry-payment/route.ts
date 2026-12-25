import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, consultationPayments } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { rateLimit } from "@/lib/rate-limit";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    if (!await rateLimit(`consultation-retry:${user.id}`, 5)) {
      return NextResponse.json({ error: "Too many payment retry attempts. Please wait." }, { status: 429 });
    }
    const { id } = await params;
    const [record] = await db.select({
      bookingId: consultationBookings.id, price: consultationBookings.price,
      holdExpiresAt: consultationBookings.holdExpiresAt, status: consultationBookings.status,
      providerOrderId: consultationPayments.providerOrderId, paymentStatus: consultationPayments.status,
    }).from(consultationBookings).innerJoin(consultationPayments, eq(consultationPayments.bookingId, consultationBookings.id))
      .where(and(eq(consultationBookings.id, id), eq(consultationBookings.patientId, user.id))).limit(1);
    if (!record) return NextResponse.json({ error: "Consultation payment not found." }, { status: 404 });
    if (record.status !== "pending_payment" || !record.holdExpiresAt || record.holdExpiresAt <= new Date() ||
        !record.providerOrderId || !["pending", "failed"].includes(record.paymentStatus)) {
      return NextResponse.json({ error: "This payment can no longer be retried. The booking hold has expired." }, { status: 409 });
    }
    await db.update(consultationPayments).set({ status: "pending", updatedAt: new Date() })
      .where(and(eq(consultationPayments.bookingId, id), eq(consultationPayments.status, record.paymentStatus)));
    return NextResponse.json({
      bookingId: id, amount: record.price, currency: getEnv().CURRENCY,
      razorpayOrderId: record.providerOrderId,
      publicKeyId: getEnv().NEXT_PUBLIC_RAZORPAY_KEY_ID,
      holdExpiresAt: record.holdExpiresAt,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
