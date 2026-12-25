import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { requestConsultationRefund } from "@/lib/consultation-actions";

const schema = z.object({
  amount: z.number().int().positive(),
  reason: z.string().trim().min(1).max(500),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin();
    const { id } = await params;
    const input = schema.parse(await request.json());
    const result = await requestConsultationRefund({
      bookingId: id, actorUserId: admin.id, amount: input.amount, reason: input.reason,
    });
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
