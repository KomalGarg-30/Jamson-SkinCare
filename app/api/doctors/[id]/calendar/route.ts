import { and, eq, gt, lt, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, doctors, doctorTimeOff, doctorWeeklyAvailability } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { buildConsultationSlots, isValidConsultationDate } from "@/lib/consultations";

function nextMonthDate(year: number, month: number) {
  const date = new Date(Date.UTC(year, month, 1));
  return date.toISOString().slice(0, 10);
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const month = new URL(request.url).searchParams.get("month") || "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !isValidConsultationDate(`${month}-01`)) {
      return NextResponse.json({ error: "Choose a valid calendar month." }, { status: 400 });
    }

    const [yearText, monthText] = month.split("-");
    const year = Number(yearText);
    const monthNumber = Number(monthText);
    const firstDate = `${month}-01`;
    const nextDate = nextMonthDate(year, monthNumber);
    const monthStart = new Date(`${firstDate}T00:00:00+05:30`);
    const monthEnd = new Date(`${nextDate}T00:00:00+05:30`);
    const now = new Date();
    const [doctor] = await db.select().from(doctors)
      .where(and(eq(doctors.id, id), eq(doctors.isVisible, true))).limit(1);
    if (!doctor) return NextResponse.json({ error: "Doctor not found." }, { status: 404 });

    const [availability, bookings, timeOff] = await Promise.all([
      db.select().from(doctorWeeklyAvailability).where(eq(doctorWeeklyAvailability.doctorId, id)),
      db.select({ startsAt: consultationBookings.startsAt, endsAt: consultationBookings.endsAt })
        .from(consultationBookings).where(and(
          eq(consultationBookings.doctorId, id),
          lt(consultationBookings.startsAt, monthEnd),
          gt(consultationBookings.endsAt, monthStart),
          or(eq(consultationBookings.status, "confirmed"), and(
            eq(consultationBookings.status, "pending_payment"),
            gt(consultationBookings.holdExpiresAt, now),
          )),
        )),
      db.select({ startsAt: doctorTimeOff.startsAt, endsAt: doctorTimeOff.endsAt })
        .from(doctorTimeOff).where(and(
          eq(doctorTimeOff.doctorId, id),
          lt(doctorTimeOff.startsAt, monthEnd),
          gt(doctorTimeOff.endsAt, monthStart),
        )),
    ]);

    const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    const days = Array.from({ length: daysInMonth }, (_, index) => {
      const date = `${month}-${String(index + 1).padStart(2, "0")}`;
      const dayStart = new Date(`${date}T00:00:00+05:30`);
      const dayEnd = new Date(dayStart.getTime() + 86_400_000);
      const slots = buildConsultationSlots({
        date, availability, durationMinutes: doctor.durationMinutes,
        bufferMinutes: doctor.bufferMinutes, minNoticeMinutes: doctor.minNoticeMinutes,
        advanceBookingDays: doctor.advanceBookingDays, now,
        bookings: bookings.filter((item) => item.startsAt < dayEnd && item.endsAt > dayStart),
        timeOff: timeOff.filter((item) => item.startsAt < dayEnd && item.endsAt > dayStart),
      });
      return { date, slotCount: slots.length };
    });

    return NextResponse.json({ month, days, timeZone: "Asia/Kolkata" });
  } catch (error) {
    return errorResponse(error);
  }
}
