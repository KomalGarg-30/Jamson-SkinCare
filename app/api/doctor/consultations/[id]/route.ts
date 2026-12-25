import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { consultationAuditLogs, consultationBookings } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireDoctor } from "@/lib/auth";
import { encryptDoctorNotes } from "@/lib/consultation-actions";
import { notifyConsultation } from "@/lib/consultation-email";
import { db } from "@/lib/db";

const schema = z.object({
  notes: z.string().trim().max(5000).optional(),
  meetingUrl: z.url().refine((value) => value.startsWith("https://")).nullable().optional(),
  status: z.enum(["completed", "no_show"]).optional(),
});

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const doctor = await requireDoctor();
    const { id } = await params;
    const input = schema.parse(await request.json());
    const updated = await db.transaction(async (tx) => {
      const [booking] = await tx.select().from(consultationBookings)
        .where(and(eq(consultationBookings.id, id), eq(consultationBookings.doctorId, doctor.doctorId)))
        .for("update").limit(1);
      if (!booking) return { error: "Consultation not found.", status: 404 as const };
      if (input.status && booking.status !== "confirmed") {
        return { error: "Only confirmed consultations can be completed or marked no-show.", status: 409 as const };
      }
      await tx.update(consultationBookings).set({
        ...(input.notes !== undefined ? { doctorNotes: encryptDoctorNotes(input.notes) } : {}),
        ...(input.meetingUrl !== undefined ? { meetingUrl: input.meetingUrl } : {}),
        ...(input.status ? { status: input.status } : {}),
        updatedAt: new Date(),
      }).where(eq(consultationBookings.id, id));
      await tx.insert(consultationAuditLogs).values({
        bookingId: id, actorUserId: doctor.id, action: input.status ? `booking_${input.status}` : "doctor_record_updated",
      });
      return { bookingId: id };
    });
    if ("error" in updated) return NextResponse.json({ error: updated.error }, { status: updated.status });
    if (input.meetingUrl) notifyConsultation(id, "link_updated");
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
