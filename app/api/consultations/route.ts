import { and, eq, gt, lt, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  consultationAuditLogs, consultationBookings, consultationPayments, doctors,
  doctorTimeOff, doctorWeeklyAvailability, users,
} from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { notifyConsultation } from "@/lib/consultation-email";
import { buildConsultationSlots, decryptPrivateValue, encryptPrivateValue, hasConsultationAccess } from "@/lib/consultations";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { razorpayClient } from "@/lib/payment-service";
import { rateLimitMany } from "@/lib/rate-limit";

const bookingSchema = z.object({
  doctorId: z.uuid(),
  startsAt: z.iso.datetime(),
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().regex(/^[+0-9()\-\s]{8,20}$/),
  reason: z.string().trim().min(3, "Please describe your reason in at least 3 characters.").max(2000),
  consent: z.literal(true),
});

function istDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(value);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

export async function GET() {
  try {
    const user = await requireUser();
    const rows = await db.select({
      id: consultationBookings.id, patientId: consultationBookings.patientId,
      doctorUserId: doctors.userId, doctorId: doctors.id, doctorSlug: doctors.slug,
      doctorName: doctors.name, doctorPhoto: doctors.photoUrl, specialisation: doctors.specialisation,
      startsAt: consultationBookings.startsAt, endsAt: consultationBookings.endsAt,
      price: consultationBookings.price, status: consultationBookings.status,
      paymentStatus: consultationBookings.paymentStatus, meetingUrl: consultationBookings.meetingUrl,
      holdExpiresAt: consultationBookings.holdExpiresAt, patientReason: consultationBookings.patientReason,
      createdAt: consultationBookings.createdAt,
    }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
      .where(eq(consultationBookings.patientId, user.id));
    return NextResponse.json({ consultations: rows.filter((row) => hasConsultationAccess({
      role: user.role, actorId: user.id, patientId: row.patientId, doctorUserId: row.doctorUserId,
    })).map((row) => ({
      ...row, reason: decryptPrivateValue(row.patientReason), patientReason: undefined,
    })) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (!await rateLimitMany([`consultation-booking:user:${user.id}`, `consultation-booking:ip:${ip}`], 5, 60_000)) {
      return NextResponse.json({ error: "Too many booking attempts. Please wait a moment." }, { status: 429 });
    }
    const input = bookingSchema.parse(await request.json());
    const startsAt = new Date(input.startsAt);
    if (!Number.isFinite(startsAt.getTime()) || startsAt.getSeconds() !== 0 || startsAt.getMilliseconds() !== 0) {
      return NextResponse.json({ error: "Choose an available appointment time." }, { status: 400 });
    }
    const date = istDate(startsAt);
    const dayStart = new Date(`${date}T00:00:00+05:30`);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const now = new Date();
    const reserved = await db.transaction(async (tx) => {
      const [doctor] = await tx.select().from(doctors)
        .where(and(eq(doctors.id, input.doctorId), eq(doctors.isVisible, true))).for("update").limit(1);
      if (!doctor) return { error: "This doctor is not available for booking.", status: 404 as const };
      const [patient] = await tx.select({
        email: users.email, emailVerified: users.emailVerified, phone: users.phone,
      }).from(users).where(eq(users.id, user.id)).limit(1);
      if (!patient?.emailVerified) return { error: "Verify your email before booking.", status: 403 as const };
      const [availability, bookings, timeOff] = await Promise.all([
        tx.select().from(doctorWeeklyAvailability).where(eq(doctorWeeklyAvailability.doctorId, doctor.id)),
        tx.select({ startsAt: consultationBookings.startsAt, endsAt: consultationBookings.endsAt })
          .from(consultationBookings).where(and(
            eq(consultationBookings.doctorId, doctor.id),
            lt(consultationBookings.startsAt, dayEnd),
            gt(consultationBookings.endsAt, dayStart),
            or(eq(consultationBookings.status, "confirmed"), and(
              eq(consultationBookings.status, "pending_payment"),
              gt(consultationBookings.holdExpiresAt, now),
            )),
          )),
        tx.select({ startsAt: doctorTimeOff.startsAt, endsAt: doctorTimeOff.endsAt })
          .from(doctorTimeOff).where(and(
            eq(doctorTimeOff.doctorId, doctor.id),
            lt(doctorTimeOff.startsAt, dayEnd),
            gt(doctorTimeOff.endsAt, dayStart),
          )),
      ]);
      const slots = buildConsultationSlots({
        date, availability, durationMinutes: doctor.durationMinutes, bufferMinutes: doctor.bufferMinutes,
        minNoticeMinutes: doctor.minNoticeMinutes, advanceBookingDays: doctor.advanceBookingDays,
        now, bookings, timeOff,
      });
      if (!slots.some((slot) => slot.getTime() === startsAt.getTime())) {
        return { error: "That slot is no longer available. Choose another time.", status: 409 as const };
      }

      const endsAt = new Date(startsAt.getTime() + doctor.durationMinutes * 60_000);
      const price = doctor.isFree ? 0 : doctor.price;
      const [booking] = await tx.insert(consultationBookings).values({
        doctorId: doctor.id, patientId: user.id, patientName: input.name,
        patientEmail: patient.email, patientPhone: input.phone,
        startsAt, endsAt, price,
        status: doctor.isFree ? "confirmed" : "pending_payment",
        paymentStatus: doctor.isFree ? "not_required" : "pending",
        holdExpiresAt: doctor.isFree ? null : new Date(now.getTime() + 10 * 60_000),
        calendarSyncPending: doctor.isFree,
        patientReason: encryptPrivateValue(input.reason),
        consentAt: now,
      }).returning();
      await tx.insert(consultationAuditLogs).values({
        bookingId: booking.id, actorUserId: user.id,
        action: doctor.isFree ? "booking_confirmed" : "payment_slot_held",
        metadata: { startsAt: startsAt.toISOString(), amount: price },
      });
      if (!doctor.isFree) {
        await tx.insert(consultationPayments).values({ bookingId: booking.id, amount: price, status: "created" });
      }
      return { booking, doctor, paymentRequired: !doctor.isFree };
    });
    if ("error" in reserved) return NextResponse.json({ error: reserved.error }, { status: reserved.status });
    if (!reserved.paymentRequired) {
      notifyConsultation(reserved.booking.id, "confirmed").catch((error: unknown) =>
        console.error("Consultation notification scheduling failed.", { name: error instanceof Error ? error.name : "UnknownError" }));
      return NextResponse.json({ bookingId: reserved.booking.id, status: "confirmed" });
    }

    try {
      const providerOrder = await razorpayClient().orders.create({
        amount: reserved.booking.price,
        currency: getEnv().CURRENCY,
        receipt: reserved.booking.id,
      });
      const [payment] = await db.update(consultationPayments).set({
        providerOrderId: providerOrder.id, status: "pending", updatedAt: new Date(),
      }).where(eq(consultationPayments.bookingId, reserved.booking.id)).returning({ id: consultationPayments.id });
      if (!payment) throw new Error("Payment reservation could not be completed.");
      return NextResponse.json({
        bookingId: reserved.booking.id,
        amount: providerOrder.amount,
        currency: providerOrder.currency,
        razorpayOrderId: providerOrder.id,
        publicKeyId: getEnv().NEXT_PUBLIC_RAZORPAY_KEY_ID,
        holdExpiresAt: reserved.booking.holdExpiresAt,
      });
    } catch (error) {
      await db.transaction(async (tx) => {
        await tx.update(consultationBookings).set({
          status: "cancelled", paymentStatus: "failed", holdExpiresAt: null, canceledAt: new Date(), updatedAt: new Date(),
        }).where(eq(consultationBookings.id, reserved.booking.id));
        await tx.update(consultationPayments).set({ status: "failed", updatedAt: new Date() })
          .where(eq(consultationPayments.bookingId, reserved.booking.id));
        await tx.insert(consultationAuditLogs).values({
          bookingId: reserved.booking.id, actorUserId: user.id, action: "payment_order_creation_failed",
        });
      });
      throw error;
    }
  } catch (error) {
    return errorResponse(error);
  }
}
