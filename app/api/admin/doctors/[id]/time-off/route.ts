import { and, eq, gt, lt, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { consultationAuditLogs, consultationBookings, doctors, doctorTimeOff } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";

const schema = z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime() });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const parsedId = z.uuid().safeParse(id);
    if (!parsedId.success) return NextResponse.json({ error: "Choose a valid doctor." }, { status: 400 });
    const input = schema.parse(await request.json());
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (endsAt <= startsAt) return NextResponse.json({ error: "End time must be after start time." }, { status: 400 });
    const result = await db.transaction(async (tx) => {
      const [doctor] = await tx.select({ id: doctors.id }).from(doctors)
        .where(eq(doctors.id, parsedId.data)).for("update").limit(1);
      if (!doctor) return { error: "Doctor not found.", status: 404 as const };
      const [conflict] = await tx.select({ id: consultationBookings.id }).from(consultationBookings)
        .where(and(
          eq(consultationBookings.doctorId, doctor.id),
          lt(consultationBookings.startsAt, endsAt),
          gt(consultationBookings.endsAt, startsAt),
          or(eq(consultationBookings.status, "confirmed"), and(
            eq(consultationBookings.status, "pending_payment"),
            gt(consultationBookings.holdExpiresAt, new Date()),
          )),
        )).limit(1);
      if (conflict) return { error: "This holiday overlaps an existing consultation.", status: 409 as const };
      const [period] = await tx.insert(doctorTimeOff).values({ doctorId: doctor.id, startsAt, endsAt }).returning();
      await tx.insert(consultationAuditLogs).values({
        actorUserId: admin.id, action: "admin_doctor_holiday_added",
        metadata: { doctorId: doctor.id, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
      });
      return { period };
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ timeOff: result.period }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const timeOffId = z.uuid().safeParse(new URL(request.url).searchParams.get("timeOffId"));
    if (!timeOffId.success) return NextResponse.json({ error: "Choose a valid holiday entry." }, { status: 400 });
    const [removed] = await db.delete(doctorTimeOff).where(and(
      eq(doctorTimeOff.id, timeOffId.data), eq(doctorTimeOff.doctorId, id),
    )).returning({ id: doctorTimeOff.id });
    if (!removed) return NextResponse.json({ error: "Holiday entry not found." }, { status: 404 });
    await db.insert(consultationAuditLogs).values({
      actorUserId: admin.id, action: "admin_doctor_holiday_removed",
      metadata: { doctorId: id, timeOffId: removed.id },
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
