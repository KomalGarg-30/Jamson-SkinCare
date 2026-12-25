import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { consultationBookings, consultationPayments } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { notifyConsultation } from "@/lib/consultation-email";
import { settleConsultationPayment } from "@/lib/consultation-payments";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { razorpayClient, verifyPaymentSignature } from "@/lib/payment-service";
import { rateLimit } from "@/lib/rate-limit";

const schema = z.object({
  bookingId: z.uuid(),
  razorpay_order_id: z.string().min(1).max(120),
  razorpay_payment_id: z.string().min(1).max(120),
  razorpay_signature: z.string().min(1).max(200),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    if (!await rateLimit(`consultation-payment:${user.id}`, 8)) {
      return NextResponse.json({ error: "Too many payment verification attempts. Please wait." }, { status: 429 });
    }
    const input = schema.parse(await request.json());
    const [record] = await db.select({
      bookingId: consultationBookings.id, patientId: consultationBookings.patientId,
      paymentAmount: consultationPayments.amount, providerOrderId: consultationPayments.providerOrderId,
      paymentStatus: consultationPayments.status,
    }).from(consultationPayments).innerJoin(consultationBookings, eq(consultationPayments.bookingId, consultationBookings.id))
      .where(and(
        eq(consultationBookings.id, input.bookingId),
        eq(consultationBookings.patientId, user.id),
        eq(consultationPayments.providerOrderId, input.razorpay_order_id),
      )).limit(1);
    if (!record) return NextResponse.json({ error: "Payment reservation not found." }, { status: 404 });
    if (record.paymentStatus === "paid") return NextResponse.json({ success: true, alreadyPaid: true });
    if (!verifyPaymentSignature(input.razorpay_order_id, input.razorpay_payment_id, input.razorpay_signature)) {
      console.error("Consultation payment signature verification failed.", { userId: user.id, bookingId: input.bookingId });
      return NextResponse.json({ error: "Payment verification failed." }, { status: 400 });
    }
    const gatewayPayment = await razorpayClient().payments.fetch(input.razorpay_payment_id) as {
      order_id?: string; amount?: number; currency?: string; status?: string;
    };
    if (gatewayPayment.order_id !== input.razorpay_order_id ||
        gatewayPayment.amount !== record.paymentAmount ||
        gatewayPayment.currency !== getEnv().CURRENCY) {
      console.error("Consultation payment amount or order identity mismatch.", { userId: user.id, bookingId: input.bookingId });
      return NextResponse.json({ error: "Payment verification failed." }, { status: 400 });
    }
    if (gatewayPayment.status === "authorized") {
      await razorpayClient().payments.capture(input.razorpay_payment_id, record.paymentAmount, getEnv().CURRENCY);
    } else if (gatewayPayment.status !== "captured") {
      return NextResponse.json({ error: "Payment was not captured. The slot remains held for up to 10 minutes." }, { status: 409 });
    }
    const settled = await settleConsultationPayment({
      providerOrderId: input.razorpay_order_id,
      providerPaymentId: input.razorpay_payment_id,
      amount: gatewayPayment.amount,
    });
    if (settled.state === "amount_mismatch" || settled.state === "not_found") {
      return NextResponse.json({ error: "This payment could not be matched to the booking." }, { status: 409 });
    }
    if (settled.state === "paid") notifyConsultation(input.bookingId, "confirmed");
    if (settled.state === "refund_failed") {
      return NextResponse.json({ error: "Payment arrived after the slot expired. Refund processing needs support review." }, { status: 409 });
    }
    return NextResponse.json({
      success: true, alreadyPaid: settled.state === "already_processed",
      refunded: settled.state === "refund",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
