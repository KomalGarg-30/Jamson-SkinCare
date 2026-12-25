import { and, eq, isNull } from "drizzle-orm";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgQueryResultHKT, PgTransaction } from "drizzle-orm/pg-core";
import { couponAssignments, couponEvents } from "@/db/schema";
import * as schema from "@/db/schema";

type CouponTransaction = PgTransaction<PgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

export async function linkPendingCouponAssignments(tx: CouponTransaction, userId: string, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  const linked = await tx.update(couponAssignments).set({ userId })
    .where(and(
      eq(couponAssignments.email, normalizedEmail),
      isNull(couponAssignments.userId),
      isNull(couponAssignments.removedAt),
    )).returning({ couponId: couponAssignments.couponId });
  for (const assignment of linked) {
    await tx.insert(couponEvents).values({
      couponId: assignment.couponId,
      eventType: "linked",
      actorType: "system",
      targetUserId: userId,
      reason: "Pending email assignment linked after verified sign-in.",
      metadata: { email: normalizedEmail },
    });
  }
  return linked.length;
}
