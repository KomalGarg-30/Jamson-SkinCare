import { and, eq, gt, lt, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, doctors, doctorTimeOff, doctorWeeklyAvailability } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { buildConsultationSlots, isValidConsultationDate } from "@/lib/consultations";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const date = new URL(request.url).searchParams.get("date") || "";
    if (!isValidConsultationDate(date)) return NextResponse.json({ error: "Choose a valid date." }, { status: 400 });
    const [doctor] = await db.select().from(doctors).where(and(eq(doctors.id, id), eq(doctors.isVisible, true))).limit(1);
    if (!doctor) return NextResponse.json({ error: "Doctor not found." }, { status: 404 });
    const dayStart = new Date(`${date}T00:00:00+05:30`);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const now = new Date();
    const [availability, bookings, timeOff] = await Promise.all([
      db.select().from(doctorWeeklyAvailability).where(eq(doctorWeeklyAvailability.doctorId, id)),
      db.select({ startsAt: consultationBookings.startsAt, endsAt: consultationBookings.endsAt })
        .from(consultationBookings).where(and(
          eq(consultationBookings.doctorId, id),
          lt(consultationBookings.startsAt, dayEnd),
          gt(consultationBookings.endsAt, dayStart),
          or(eq(consultationBookings.status, "confirmed"), and(
            eq(consultationBookings.status, "pending_payment"),
            gt(consultationBookings.holdExpiresAt, now),
          )),
        )),
      db.select({ startsAt: doctorTimeOff.startsAt, endsAt: doctorTimeOff.endsAt })
        .from(doctorTimeOff).where(and(
          eq(doctorTimeOff.doctorId, id),
          lt(doctorTimeOff.startsAt, dayEnd),
          gt(doctorTimeOff.endsAt, dayStart),
        )),
    ]);
    const slots = buildConsultationSlots({
      date, availability, durationMinutes: doctor.durationMinutes, bufferMinutes: doctor.bufferMinutes,
      minNoticeMinutes: doctor.minNoticeMinutes, advanceBookingDays: doctor.advanceBookingDays,
      bookings, timeOff,
    });
    return NextResponse.json({ slots: slots.map((slot) => slot.toISOString()), timeZone: "Asia/Kolkata" });
  } catch (error) {
    return errorResponse(error);
  }
}
