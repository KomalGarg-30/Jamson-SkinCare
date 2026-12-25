import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { doctors } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireDoctor } from "@/lib/auth";
import { disconnectDoctorGoogleCalendar } from "@/lib/google-calendar";
import { db } from "@/lib/db";

export async function GET() {
  try {
    const doctor = await requireDoctor();
    const [calendar] = await db.select({
      email: doctors.googleCalendarEmail,
      refreshToken: doctors.googleCalendarRefreshToken,
    }).from(doctors).where(eq(doctors.id, doctor.doctorId)).limit(1);
    return NextResponse.json({
      connected: Boolean(calendar?.refreshToken),
      email: calendar?.refreshToken ? calendar.email : null,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE() {
  try {
    const doctor = await requireDoctor();
    await disconnectDoctorGoogleCalendar(doctor.doctorId, doctor.id);
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
