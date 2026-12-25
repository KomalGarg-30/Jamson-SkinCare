import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { consultationBookings } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { cancelConsultation, rescheduleConsultation } from "@/lib/consultation-actions";
import { notifyConsultation } from "@/lib/consultation-email";
import { db } from "@/lib/db";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("reschedule"), startsAt: z.iso.datetime() }),
]);

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await params;
    const input = schema.parse(await request.json());
    const [booking] = await db.select({ id: consultationBookings.id, patientId: consultationBookings.patientId })
      .from(consultationBookings).where(and(eq(consultationBookings.id, id), eq(consultationBookings.patientId, user.id))).limit(1);
    if (!booking) return NextResponse.json({ error: "Consultation not found." }, { status: 404 });
    if (input.action === "cancel") {
      const result = await cancelConsultation(id, user.id);
      if ("error" in result && result.error) return NextResponse.json({ error: result.error }, { status: result.status });
      notifyConsultation(id, "cancelled");
      return NextResponse.json({ success: true, refundStatus: result.refundStatus });
    }
    const result = await rescheduleConsultation(id, user.id, new Date(input.startsAt));
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    notifyConsultation(id, "rescheduled");
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
