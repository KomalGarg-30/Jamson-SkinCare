import { inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { settings } from "@/db/schema";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/api";

export async function GET() {
  try {
    const rows = await db.select().from(settings).where(inArray(settings.key, [
      "consultation_cancel_before_hours", "consultation_refund_percent",
    ]));
    const values = Object.fromEntries(rows.map((item) => [item.key, Number(item.value)]));
    return NextResponse.json({
      cancelBeforeHours: values.consultation_cancel_before_hours ?? 24,
      refundPercent: values.consultation_refund_percent ?? 100,
    }, { headers: { "cache-control": "public, max-age=60" } });
  } catch (error) {
    return errorResponse(error);
  }
}
