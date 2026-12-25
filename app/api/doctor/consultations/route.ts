import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, doctors } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireDoctor } from "@/lib/auth";
import { decryptPrivateValue, hasConsultationAccess } from "@/lib/consultations";
import { db } from "@/lib/db";

export async function GET() {
  try {
    const doctor = await requireDoctor();
    const rows = await db.select({
      patientId: consultationBookings.patientId, doctorUserId: doctors.userId,
      id: consultationBookings.id, patientName: consultationBookings.patientName,
      patientEmail: consultationBookings.patientEmail, patientPhone: consultationBookings.patientPhone,
      startsAt: consultationBookings.startsAt, endsAt: consultationBookings.endsAt,
      status: consultationBookings.status, paymentStatus: consultationBookings.paymentStatus,
      patientReason: consultationBookings.patientReason, doctorNotes: consultationBookings.doctorNotes,
      meetingUrl: consultationBookings.meetingUrl, price: consultationBookings.price,
    }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
      .where(eq(doctors.id, doctor.doctorId)).orderBy(asc(consultationBookings.startsAt));
    return NextResponse.json({ consultations: rows.filter((row) => hasConsultationAccess({
      role: doctor.role, actorId: doctor.id, patientId: row.patientId, doctorUserId: row.doctorUserId,
    })).map((row) => ({
      ...row, reason: decryptPrivateValue(row.patientReason), notes: decryptPrivateValue(row.doctorNotes),
      patientReason: undefined, doctorNotes: undefined,
    })) });
  } catch (error) {
    return errorResponse(error);
  }
}
