import { and, eq, gt, lt, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { consultationAuditLogs, consultationBookings, doctors, doctorTimeOff } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireDoctor } from "@/lib/auth";
import { db } from "@/lib/db";

const schema = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
});

export async function GET() {
  try {
    const doctor = await requireDoctor();
    const timeOff = await db.select().from(doctorTimeOff)
      .where(eq(doctorTimeOff.doctorId, doctor.doctorId));
    return NextResponse.json({ timeOff });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const doctor = await requireDoctor();
    const input = schema.parse(await request.json());
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt) return NextResponse.json({ error: "End time must be after start time." }, { status: 400 });
    const result = await db.transaction(async (tx) => {
      await tx.select({ id: doctors.id }).from(doctors)
        .where(eq(doctors.id, doctor.doctorId)).for("update").limit(1);
      const [conflict] = await tx.select({ id: consultationBookings.id }).from(consultationBookings)
        .where(and(
          eq(consultationBookings.doctorId, doctor.doctorId),
          lt(consultationBookings.startsAt, endsAt),
          gt(consultationBookings.endsAt, startsAt),
          or(eq(consultationBookings.status, "confirmed"), and(
            eq(consultationBookings.status, "pending_payment"),
            gt(consultationBookings.holdExpiresAt, new Date()),
          )),
        )).limit(1);
      if (conflict) return { error: "This time off overlaps an existing consultation.", status: 409 as const };
      const [period] = await tx.insert(doctorTimeOff).values({
        doctorId: doctor.doctorId, startsAt, endsAt,
      }).returning();
      await tx.insert(consultationAuditLogs).values({
        actorUserId: doctor.id, action: "doctor_time_off_added",
        metadata: { startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
      });
      return { period };
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ timeOff: result.period }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const doctor = await requireDoctor();
    const id = new URL(request.url).searchParams.get("id");
    const parsedId = z.uuid().safeParse(id);
    if (!parsedId.success) return NextResponse.json({ error: "Choose a valid time-off entry." }, { status: 400 });
    const [removed] = await db.delete(doctorTimeOff).where(and(
      eq(doctorTimeOff.id, parsedId.data), eq(doctorTimeOff.doctorId, doctor.doctorId),
    )).returning({ id: doctorTimeOff.id });
    if (!removed) return NextResponse.json({ error: "Time off not found." }, { status: 404 });
    await db.insert(consultationAuditLogs).values({
      actorUserId: doctor.id, action: "doctor_time_off_removed",
      metadata: { timeOffId: removed.id },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
