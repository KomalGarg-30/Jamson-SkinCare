import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { consultationAuditLogs, consultationBookings } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { cancelConsultation, rescheduleConsultation } from "@/lib/consultation-actions";
import { notifyConsultation } from "@/lib/consultation-email";
import { db } from "@/lib/db";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("reschedule"), startsAt: z.iso.datetime() }),
  z.object({ action: z.literal("meeting_link"), meetingUrl: z.url().refine((value) => value.startsWith("https://")) }),
  z.object({ action: z.literal("completed") }),
  z.object({ action: z.literal("no_show") }),
]);

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const input = schema.parse(await request.json());
    if (input.action === "cancel") {
      const result = await cancelConsultation(id, admin.id);
      if ("error" in result && result.error) return NextResponse.json({ error: result.error }, { status: result.status });
      notifyConsultation(id, "cancelled");
      return NextResponse.json({ success: true, refundStatus: result.refundStatus });
    }
    if (input.action === "reschedule") {
      const result = await rescheduleConsultation(id, admin.id, new Date(input.startsAt));
      if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
      notifyConsultation(id, "rescheduled");
      return NextResponse.json({ success: true });
    }
    const updated = await db.transaction(async (tx) => {
      const [booking] = await tx.select({ id: consultationBookings.id, status: consultationBookings.status })
        .from(consultationBookings).where(eq(consultationBookings.id, id)).for("update").limit(1);
      if (!booking) return { error: "Consultation not found.", status: 404 as const };
      if (input.action !== "meeting_link" && booking.status !== "confirmed") {
        return { error: "Only confirmed consultations can be completed or marked no-show.", status: 409 as const };
      }
      const status = input.action === "completed" ? "completed" : input.action === "no_show" ? "no_show" : booking.status;
      await tx.update(consultationBookings).set({
        ...(input.action === "meeting_link" ? { meetingUrl: input.meetingUrl } : { status }),
        updatedAt: new Date(),
      }).where(eq(consultationBookings.id, id));
      await tx.insert(consultationAuditLogs).values({
        bookingId: id, actorUserId: admin.id, action: input.action === "meeting_link" ? "meeting_link_updated" : `booking_${input.action}`,
      });
      return { success: true as const };
    });
    if ("error" in updated && updated.error) return NextResponse.json({ error: updated.error }, { status: updated.status });
    if (input.action === "meeting_link") notifyConsultation(id, "link_updated");
    return NextResponse.json(updated);
  } catch (error) {
    return errorResponse(error);
  }
}
