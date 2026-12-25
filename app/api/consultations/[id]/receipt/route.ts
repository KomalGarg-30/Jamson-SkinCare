import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, consultationPayments, doctors } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const [receipt] = await db.select({
      bookingId: consultationBookings.id, startsAt: consultationBookings.startsAt,
      doctorName: doctors.name, price: consultationBookings.price,
      bookingStatus: consultationBookings.status, paymentStatus: consultationBookings.paymentStatus,
      providerPaymentId: consultationPayments.providerPaymentId, paymentAmount: consultationPayments.amount,
      paymentCreatedAt: consultationPayments.createdAt, paymentStatusValue: consultationPayments.status,
    }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
      .leftJoin(consultationPayments, eq(consultationPayments.bookingId, consultationBookings.id))
      .where(and(eq(consultationBookings.id, id), eq(consultationBookings.patientId, user.id))).limit(1);
    if (!receipt) return NextResponse.json({ error: "Consultation not found." }, { status: 404 });
    return NextResponse.json({ receipt });
  } catch (error) {
    return errorResponse(error);
  }
}
