import { inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { settings } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";

const schema = z.object({
  cancelBeforeHours: z.number().int().min(0).max(720),
  refundPercent: z.number().int().min(0).max(100),
});
const keys = ["consultation_cancel_before_hours", "consultation_refund_percent"] as const;

export async function GET() {
  try {
    await requireAdmin();
    const rows = await db.select().from(settings).where(inArray(settings.key, [...keys]));
    const values = Object.fromEntries(rows.map((item) => [item.key, Number(item.value)]));
    return NextResponse.json({
      cancelBeforeHours: values.consultation_cancel_before_hours ?? 24,
      refundPercent: values.consultation_refund_percent ?? 100,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    await requireAdmin();
    const values = schema.parse(await request.json());
    await db.transaction(async (tx) => {
      for (const [key, value] of [
        [keys[0], values.cancelBeforeHours], [keys[1], values.refundPercent],
      ] as const) {
        await tx.insert(settings).values({ key, value: String(value) }).onConflictDoUpdate({
          target: settings.key, set: { value: String(value), updatedAt: new Date() },
        });
      }
    });
    return NextResponse.json({ success: true, ...values });
  } catch (error) {
    return errorResponse(error);
  }
}
