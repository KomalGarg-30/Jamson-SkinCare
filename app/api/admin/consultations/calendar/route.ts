import { and, asc, eq, gt, lt } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, doctors } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    const month = params.get("month") || "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return NextResponse.json({ error: "Choose a valid calendar month." }, { status: 400 });
    }
    const page = Math.max(1, Math.min(1000, Number(params.get("page") || 1)));
    const pageSize = 200;
    const [yearText, monthText] = month.split("-");
    const year = Number(yearText);
    const monthNumber = Number(monthText);
    const monthStart = new Date(`${month}-01T00:00:00+05:30`);
    const monthEnd = new Date(`${new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10)}T00:00:00+05:30`);
    if (!Number.isFinite(monthStart.getTime()) || !Number.isFinite(monthEnd.getTime())) {
      return NextResponse.json({ error: "Choose a valid calendar month." }, { status: 400 });
    }
    const rows = await db.select({
      id: consultationBookings.id, doctorId: doctors.id, doctorName: doctors.name,
      patientName: consultationBookings.patientName, startsAt: consultationBookings.startsAt,
      endsAt: consultationBookings.endsAt, status: consultationBookings.status,
    }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
      .where(and(
        lt(consultationBookings.startsAt, monthEnd),
        gt(consultationBookings.endsAt, monthStart),
      )).orderBy(asc(consultationBookings.startsAt), asc(consultationBookings.id))
      .limit(pageSize + 1).offset((page - 1) * pageSize);
    return NextResponse.json({
      month,
      consultations: rows.slice(0, pageSize).map((booking) => ({
        ...booking,
        title: booking.patientName,
        detail: booking.doctorName,
      })),
      page,
      pageSize,
      hasMore: rows.length > pageSize,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
