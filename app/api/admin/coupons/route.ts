import { randomBytes } from "node:crypto";
import { and, desc, eq, gte, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  couponAssignments,
  couponEvents,
  couponRedemptions,
  couponScopes,
  coupons,
  orderItems,
  orders,
  payments,
  refunds,
  returns,
  users,
} from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { couponAssignmentEmail } from "@/lib/email-templates";
import { sendEmail } from "@/lib/email";
import { db } from "@/lib/db";
import {
  generateCouponCode,
  getCouponStatus,
  normalizeCouponCode,
  normalizeCouponEmail,
  parseIstDateTime,
  type CouponRule,
} from "@/lib/coupon-policy";

const scopeSchema = z.object({
  categoryId: z.uuid().nullable(),
  productId: z.uuid().nullable(),
}).refine((scope) => Boolean(scope.categoryId) !== Boolean(scope.productId), "Select one category or product.");

const createSchema = z.object({
  code: z.string().trim().max(50).optional(),
  kind: z.enum(["influencer", "personal"]),
  type: z.enum(["percentage", "fixed"]),
  value: z.number().positive(),
  maxDiscount: z.number().positive().nullable().optional(),
  startsAt: z.string(),
  expiresAt: z.string(),
  minOrder: z.number().nonnegative().default(0),
  maxUses: z.number().int().positive().nullable().optional(),
  maxUsesPerCustomer: z.number().int().positive().nullable().optional(),
  appliesToAll: z.boolean().default(true),
  scopes: z.array(scopeSchema).max(100).default([]),
  isActive: z.boolean().default(true),
  assignmentEmail: z.email().transform(normalizeCouponEmail),
});

const patchSchema = z.object({
  id: z.uuid(),
  archive: z.boolean().optional(),
  code: z.string().trim().min(3).max(50).optional(),
  kind: z.enum(["influencer", "personal"]).optional(),
  type: z.enum(["percentage", "fixed"]).optional(),
  value: z.number().positive().optional(),
  maxDiscount: z.number().positive().nullable().optional(),
  startsAt: z.string().optional(),
  expiresAt: z.string().optional(),
  minOrder: z.number().nonnegative().optional(),
  maxUses: z.number().int().positive().nullable().optional(),
  maxUsesPerCustomer: z.number().int().positive().nullable().optional(),
  appliesToAll: z.boolean().optional(),
  scopes: z.array(scopeSchema).max(100).optional(),
  isActive: z.boolean().optional(),
  assignmentEmail: z.email().transform(normalizeCouponEmail).optional(),
  removeAssignment: z.boolean().optional(),
});

function requestDateRange(params: URLSearchParams) {
  const from = params.get("from");
  const to = params.get("to");
  if (!from && !to) return [];
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) throw new Error("Use YYYY-MM-DD for date filters.");
  const conditions = [];
  if (from) conditions.push(gte(couponRedemptions.createdAt, parseIstDateTime(`${from}T00:00`)));
  if (to) {
    const tomorrowUtc = new Date(`${to}T00:00:00.000Z`);
    tomorrowUtc.setUTCDate(tomorrowUtc.getUTCDate() + 1);
    const nextDate = tomorrowUtc.toISOString().slice(0, 10);
    conditions.push(lt(couponRedemptions.createdAt, parseIstDateTime(`${nextDate}T00:00`)));
  }
  return conditions;
}

function couponRule(coupon: typeof coupons.$inferSelect): CouponRule {
  return {
    code: coupon.code, kind: coupon.kind, type: coupon.type, value: coupon.value,
    maxDiscount: coupon.maxDiscount, startsAt: coupon.startsAt, expiresAt: coupon.expiresAt,
    minOrder: coupon.minOrder, maxUses: coupon.maxUses, maxUsesPerCustomer: coupon.maxUsesPerCustomer,
    isActive: coupon.isActive, archivedAt: coupon.archivedAt,
  };
}

function couponSnapshot(coupon: typeof coupons.$inferSelect) {
  return {
    code: coupon.code, kind: coupon.kind, type: coupon.type, value: coupon.value,
    maxDiscount: coupon.maxDiscount, startsAt: coupon.startsAt, expiresAt: coupon.expiresAt,
    minOrder: coupon.minOrder, maxUses: coupon.maxUses, maxUsesPerCustomer: coupon.maxUsesPerCustomer,
    appliesToAll: coupon.appliesToAll, isActive: coupon.isActive, archivedAt: coupon.archivedAt,
  };
}

function paise(rupees: number) {
  const value = Math.round(rupees * 100);
  if (!Number.isSafeInteger(value)) throw new Error("Enter a valid rupee amount.");
  return value;
}

function validCode(value: string) {
  const code = normalizeCouponCode(value);
  if (!/^[A-Z0-9][A-Z0-9_-]{2,49}$/.test(code)) throw new Error("Use 3–50 letters, numbers, hyphens or underscores for the coupon code.");
  return code;
}

function validateDiscount(type: "percentage" | "fixed", value: number) {
  if (type === "percentage" && (!Number.isInteger(value) || value > 100)) {
    throw new Error("Percentage coupons must be a whole number from 1 to 100.");
  }
}

async function findVerifiedOwner(email: string) {
  const [owner] = await db.select({ id: users.id }).from(users).where(and(
    eq(users.email, email),
    eq(users.emailVerified, true),
    eq(users.isBlocked, false),
    isNull(users.deletedAt),
  )).limit(1);
  return owner?.id ?? null;
}

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    const conditions = [];
    const q = params.get("q")?.trim();
    const kind = params.get("kind");
    const archived = params.get("archived") ?? "false";
    if (q) conditions.push(or(
      ilike(coupons.code, `%${q}%`),
      sql`EXISTS (
        SELECT 1 FROM coupon_assignments current_assignment
        WHERE current_assignment.coupon_id = ${coupons.id}
          AND current_assignment.removed_at IS NULL
          AND lower(current_assignment.email) LIKE lower(${`%${q}%`})
      )`,
    ));
    if (kind === "influencer" || kind === "personal") conditions.push(eq(coupons.kind, kind));
    if (archived === "true") conditions.push(sql`${coupons.archivedAt} IS NOT NULL`);
    else if (archived !== "all") conditions.push(isNull(coupons.archivedAt));
    const rows = await db.select().from(coupons)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(coupons.createdAt)).limit(500);
    if (!rows.length) return NextResponse.json({ coupons: [], summary: { uses: 0, grossSales: 0, discountGiven: 0, refunds: 0, netSales: 0 } });

    const ids = rows.map((row) => row.id);
    const dateConditions = requestDateRange(params);
    const redemptionConditions = [
      inArray(couponRedemptions.couponId, ids),
      ...dateConditions,
    ];
    const [assignments, redemptions, itemStats, onlineRefundStats, manualRefundStats, scopes] = await Promise.all([
      db.select({
        couponId: couponAssignments.couponId,
        email: couponAssignments.email,
        userId: couponAssignments.userId,
        userName: users.name,
      }).from(couponAssignments).leftJoin(users, eq(users.id, couponAssignments.userId))
        .where(and(inArray(couponAssignments.couponId, ids), isNull(couponAssignments.removedAt))),
      db.select({
        couponId: couponRedemptions.couponId,
        uses: sql<number>`count(*) FILTER (WHERE ${couponRedemptions.status} = 'redeemed')::int`,
        reserved: sql<number>`count(*) FILTER (WHERE ${couponRedemptions.status} = 'reserved')::int`,
        uniqueCustomers: sql<number>`count(DISTINCT ${couponRedemptions.userId}) FILTER (WHERE ${couponRedemptions.status} = 'redeemed')::int`,
        discountGiven: sql<number>`COALESCE(sum(${couponRedemptions.discountAmount}) FILTER (WHERE ${couponRedemptions.status} = 'redeemed'), 0)::int`,
        grossSales: sql<number>`COALESCE(sum(${orders.subtotal}) FILTER (WHERE ${couponRedemptions.status} = 'redeemed'), 0)::int`,
      }).from(couponRedemptions).leftJoin(orders, eq(orders.id, couponRedemptions.orderId))
        .where(and(...redemptionConditions)).groupBy(couponRedemptions.couponId),
      db.select({
        couponId: couponRedemptions.couponId,
        itemsSold: sql<number>`COALESCE(sum(${orderItems.quantity}), 0)::int`,
      }).from(couponRedemptions).innerJoin(orderItems, eq(orderItems.orderId, couponRedemptions.orderId))
        .where(and(...redemptionConditions, eq(couponRedemptions.status, "redeemed")))
        .groupBy(couponRedemptions.couponId),
      db.select({
        couponId: couponRedemptions.couponId,
        refunds: sql<number>`COALESCE(sum(${refunds.amount}), 0)::int`,
      }).from(couponRedemptions).innerJoin(payments, eq(payments.orderId, couponRedemptions.orderId))
        .innerJoin(refunds, eq(refunds.paymentId, payments.id))
        .where(and(...redemptionConditions, eq(couponRedemptions.status, "redeemed"), eq(refunds.status, "processed")))
        .groupBy(couponRedemptions.couponId),
      db.select({
        couponId: couponRedemptions.couponId,
        refunds: sql<number>`COALESCE(sum(${returns.refundAmount}), 0)::int`,
      }).from(couponRedemptions).innerJoin(orders, eq(orders.id, couponRedemptions.orderId))
        .innerJoin(returns, eq(returns.orderId, couponRedemptions.orderId))
        .where(and(...redemptionConditions, eq(couponRedemptions.status, "redeemed"), eq(orders.paymentMethod, "cod"), eq(returns.status, "refunded")))
        .groupBy(couponRedemptions.couponId),
      db.select().from(couponScopes).where(inArray(couponScopes.couponId, ids)),
    ]);
    const assignmentByCoupon = new Map(assignments.map((item) => [item.couponId, item]));
    const redemptionByCoupon = new Map(redemptions.map((item) => [item.couponId, item]));
    const itemByCoupon = new Map(itemStats.map((item) => [item.couponId, item.itemsSold]));
    const refundByCoupon = new Map<string, number>();
    for (const item of [...onlineRefundStats, ...manualRefundStats]) {
      refundByCoupon.set(item.couponId, (refundByCoupon.get(item.couponId) ?? 0) + item.refunds);
    }
    const scopeByCoupon = new Map<string, typeof scopes>();
    for (const scope of scopes) scopeByCoupon.set(scope.couponId, [...(scopeByCoupon.get(scope.couponId) ?? []), scope]);

    const now = new Date();
    const couponList = rows.map((coupon) => {
      const redemption = redemptionByCoupon.get(coupon.id);
      const refundsAmount = refundByCoupon.get(coupon.id) ?? 0;
      const grossSales = redemption?.grossSales ?? 0;
      const discountGiven = redemption?.discountGiven ?? 0;
      const assignment = assignmentByCoupon.get(coupon.id);
      return {
        ...coupon,
        status: coupon.archivedAt ? "archived" : getCouponStatus(couponRule(coupon), { total: coupon.usedCount, customer: 0 }, now),
        assignment: assignment ? { email: assignment.email, userId: assignment.userId, name: assignment.userName } : null,
        scopes: scopeByCoupon.get(coupon.id) ?? [],
        stats: {
          uses: redemption?.uses ?? 0,
          reserved: redemption?.reserved ?? 0,
          uniqueCustomers: redemption?.uniqueCustomers ?? 0,
          itemsSold: itemByCoupon.get(coupon.id) ?? 0,
          grossSales,
          discountGiven,
          refunds: refundsAmount,
          netSales: Math.max(0, grossSales - discountGiven - refundsAmount),
        },
      };
    }).filter((coupon) => {
      const status = params.get("status");
      return !status || coupon.status === status;
    });
    const summary = couponList.reduce((total, coupon) => ({
      uses: total.uses + coupon.stats.uses,
      grossSales: total.grossSales + coupon.stats.grossSales,
      discountGiven: total.discountGiven + coupon.stats.discountGiven,
      refunds: total.refunds + coupon.stats.refunds,
      netSales: total.netSales + coupon.stats.netSales,
    }), { uses: 0, grossSales: 0, discountGiven: 0, refunds: 0, netSales: 0 });
    return NextResponse.json({ coupons: couponList, summary });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const data = createSchema.parse(await request.json());
    validateDiscount(data.type, data.value);
    if (!data.appliesToAll && !data.scopes.length) {
      return NextResponse.json({ error: "Select at least one category or product for a scoped coupon." }, { status: 400 });
    }
    const startsAt = parseIstDateTime(data.startsAt);
    const expiresAt = parseIstDateTime(data.expiresAt);
    if (expiresAt <= startsAt) return NextResponse.json({ error: "The end date and time must be after the start." }, { status: 400 });
    const code = data.code ? validCode(data.code) : `DCT-${generateCouponCode(randomBytes(10))}`;
    const duplicate = await db.select({ id: coupons.id }).from(coupons).where(sql`lower(${coupons.code}) = ${code.toLowerCase()}`).limit(1);
    if (duplicate.length) return NextResponse.json({ error: "That coupon code already exists." }, { status: 409 });
    const ownerUserId = await findVerifiedOwner(data.assignmentEmail);

    const coupon = await db.transaction(async (tx) => {
      const [created] = await tx.insert(coupons).values({
        code,
        kind: data.kind,
        type: data.type,
        value: data.type === "fixed" ? paise(data.value) : data.value,
        maxDiscount: data.maxDiscount == null ? null : paise(data.maxDiscount),
        startsAt,
        expiresAt,
        minOrder: paise(data.minOrder),
        maxUses: data.maxUses ?? null,
        maxUsesPerCustomer: data.maxUsesPerCustomer ?? null,
        appliesToAll: data.appliesToAll,
        isActive: data.isActive,
      }).returning();
      await tx.insert(couponAssignments).values({
        couponId: created.id,
        email: data.assignmentEmail,
        userId: ownerUserId,
        assignedBy: admin.id,
      });
      if (!data.appliesToAll) {
        await tx.insert(couponScopes).values(data.scopes.map((scope) => ({
          couponId: created.id,
          categoryId: scope.categoryId,
          productId: scope.productId,
        })));
      }
      await tx.insert(couponEvents).values([
        {
          couponId: created.id, couponCode: created.code, eventType: "created",
          actorType: "admin", actorUserId: admin.id, newValue: couponSnapshot(created),
        },
        {
          couponId: created.id, couponCode: created.code, eventType: "assigned",
          actorType: "admin", actorUserId: admin.id, actorEmail: admin.email,
          targetUserId: ownerUserId, newValue: { email: data.assignmentEmail, userId: ownerUserId },
        },
      ]);
      return created;
    });

    let emailError: string | null = null;
    try {
      await sendEmail({ to: data.assignmentEmail, ...couponAssignmentEmail({ code, kind: data.kind, startsAt, expiresAt }) });
      await db.insert(couponEvents).values({
        couponId: coupon.id, couponCode: coupon.code, eventType: "emailed",
        actorType: "admin", actorUserId: admin.id, actorEmail: admin.email,
        metadata: { recipient: data.assignmentEmail },
      });
    } catch (error) {
      emailError = error instanceof Error ? error.message : "The coupon was saved, but the assignment email was not sent.";
      await db.insert(couponEvents).values({
        couponId: coupon.id, couponCode: coupon.code, eventType: "email_failed",
        actorType: "admin", actorUserId: admin.id, actorEmail: admin.email, reason: emailError,
        metadata: { recipient: data.assignmentEmail },
      });
    }
    return NextResponse.json({ coupon, emailError }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const admin = await requireAdmin();
    const data = patchSchema.parse(await request.json());
    const result = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(coupons).where(eq(coupons.id, data.id)).for("update").limit(1);
      if (!current) return { error: "Coupon not found.", status: 404 } as const;
      if (current.archivedAt && data.archive !== true) return { error: "Archived coupons cannot be edited.", status: 409 } as const;
      const [currentAssignment] = await tx.select().from(couponAssignments)
        .where(and(eq(couponAssignments.couponId, current.id), isNull(couponAssignments.removedAt)))
        .limit(1);
      const code = data.code !== undefined ? validCode(data.code) : current.code;
      const type = data.type ?? current.type;
      if (data.type !== undefined && data.type !== current.type && data.value === undefined) {
        return { error: "Provide a new discount value when changing the discount type.", status: 400 } as const;
      }
      const value = data.value ?? (current.type === "fixed" ? current.value / 100 : current.value);
      validateDiscount(type, value);
      const startsAt = data.startsAt === undefined ? current.startsAt : parseIstDateTime(data.startsAt);
      const expiresAt = data.expiresAt === undefined ? current.expiresAt : parseIstDateTime(data.expiresAt);
      if (expiresAt <= startsAt) return { error: "The end date and time must be after the start.", status: 400 } as const;
      const appliesToAll = data.appliesToAll ?? current.appliesToAll;
      const nextScopes = data.scopes ?? await tx.select({
        categoryId: couponScopes.categoryId, productId: couponScopes.productId,
      }).from(couponScopes).where(eq(couponScopes.couponId, current.id));
      if (!appliesToAll && !nextScopes.length) {
        return { error: "Select at least one category or product for a scoped coupon.", status: 400 } as const;
      }
      const duplicate = await tx.select({ id: coupons.id }).from(coupons)
        .where(and(sql`lower(${coupons.code}) = ${code.toLowerCase()}`, sql`${coupons.id} <> ${current.id}`)).limit(1);
      if (duplicate.length) return { error: "That coupon code already exists.", status: 409 } as const;

      const now = new Date();
      const archive = data.archive === true;
      const [updated] = await tx.update(coupons).set({
        ...(data.code !== undefined ? { code } : {}),
        ...(data.kind !== undefined ? { kind: data.kind } : {}),
        ...(data.type !== undefined ? { type: data.type } : {}),
        ...(data.value !== undefined ? { value: data.type === "fixed" ? paise(data.value) : data.value } : {}),
        ...(data.maxDiscount !== undefined ? { maxDiscount: data.maxDiscount === null ? null : paise(data.maxDiscount) } : {}),
        ...(data.startsAt !== undefined ? { startsAt } : {}),
        ...(data.expiresAt !== undefined ? { expiresAt, expiredAtLoggedAt: null } : {}),
        ...(data.minOrder !== undefined ? { minOrder: paise(data.minOrder) } : {}),
        ...(data.maxUses !== undefined ? { maxUses: data.maxUses } : {}),
        ...(data.maxUsesPerCustomer !== undefined ? { maxUsesPerCustomer: data.maxUsesPerCustomer } : {}),
        appliesToAll,
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(archive ? { archivedAt: now, isActive: false } : {}),
        updatedAt: now,
      }).where(eq(coupons.id, current.id)).returning();

      if (data.appliesToAll !== undefined || data.scopes !== undefined) {
        await tx.delete(couponScopes).where(eq(couponScopes.couponId, current.id));
        if (!appliesToAll && nextScopes.length) {
          await tx.insert(couponScopes).values(nextScopes.map((scope) => ({
            couponId: current.id, categoryId: scope.categoryId, productId: scope.productId,
          })));
        }
      }

      const assignmentChanged = data.removeAssignment === true ||
        (data.assignmentEmail !== undefined && data.assignmentEmail !== normalizeCouponEmail(currentAssignment?.email ?? ""));
      let nextAssignment: { email: string; userId: string | null } | null = currentAssignment
        ? { email: currentAssignment.email, userId: currentAssignment.userId }
        : null;
      if (assignmentChanged) {
        if (currentAssignment) {
          await tx.update(couponAssignments).set({ removedAt: now })
            .where(eq(couponAssignments.id, currentAssignment.id));
        }
        nextAssignment = null;
        if (data.assignmentEmail && data.removeAssignment !== true) {
          const [owner] = await tx.select({ id: users.id }).from(users).where(and(
            eq(users.email, data.assignmentEmail),
            eq(users.emailVerified, true),
            eq(users.isBlocked, false),
            isNull(users.deletedAt),
          )).limit(1);
          await tx.insert(couponAssignments).values({
            couponId: current.id,
            email: data.assignmentEmail,
            userId: owner?.id ?? null,
            assignedBy: admin.id,
          });
          nextAssignment = { email: data.assignmentEmail, userId: owner?.id ?? null };
        }
        await tx.insert(couponEvents).values({
          couponId: current.id,
          couponCode: updated.code,
          eventType: nextAssignment ? (currentAssignment ? "reassigned" : "assigned") : "assignment_removed",
          actorType: "admin",
          actorUserId: admin.id,
          actorEmail: admin.email,
          targetUserId: nextAssignment?.userId ?? currentAssignment?.userId ?? null,
          oldValue: currentAssignment ? { email: currentAssignment.email, userId: currentAssignment.userId } : null,
          newValue: nextAssignment,
        });
      }

      const oldValue = couponSnapshot(current);
      const newValue = couponSnapshot(updated);
      const changedFields = Object.keys(data).filter((key) => !["id", "assignmentEmail", "removeAssignment", "scopes", "archive"].includes(key));
      if (changedFields.length) {
        await tx.insert(couponEvents).values({
          couponId: current.id, couponCode: updated.code, eventType: "edited",
          actorType: "admin", actorUserId: admin.id, oldValue, newValue,
        });
      }
      if (archive) {
        await tx.insert(couponEvents).values({
          couponId: current.id, couponCode: updated.code, eventType: "archived",
          actorType: "admin", actorUserId: admin.id, oldValue, newValue,
        });
      } else if (data.isActive === false && current.isActive) {
        await tx.insert(couponEvents).values({
          couponId: current.id, couponCode: updated.code, eventType: "paused",
          actorType: "admin", actorUserId: admin.id, oldValue, newValue,
        });
      } else if (data.isActive === true && !current.isActive) {
        await tx.insert(couponEvents).values({
          couponId: current.id, couponCode: updated.code, eventType: "resumed",
          actorType: "admin", actorUserId: admin.id, oldValue, newValue,
        });
      }
      return { coupon: updated, assignment: nextAssignment, assignmentChanged } as const;
    });

    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    let emailError: string | null = null;
    if (result.assignmentChanged && result.assignment) {
      try {
        await sendEmail({
          to: result.assignment.email,
          ...couponAssignmentEmail({
            code: result.coupon.code,
            kind: result.coupon.kind,
            startsAt: result.coupon.startsAt,
            expiresAt: result.coupon.expiresAt,
          }),
        });
        await db.insert(couponEvents).values({
          couponId: result.coupon.id, couponCode: result.coupon.code, eventType: "emailed",
          actorType: "admin", actorUserId: admin.id, actorEmail: admin.email,
          metadata: { recipient: result.assignment.email },
        });
      } catch (error) {
        emailError = error instanceof Error ? error.message : "The coupon was saved, but the assignment email was not sent.";
        await db.insert(couponEvents).values({
          couponId: result.coupon.id, couponCode: result.coupon.code, eventType: "email_failed",
          actorType: "admin", actorUserId: admin.id, actorEmail: admin.email, reason: emailError,
          metadata: { recipient: result.assignment.email },
        });
      }
    }
    return NextResponse.json({ coupon: result.coupon, assignment: result.assignment, emailError });
  } catch (error) {
    return errorResponse(error);
  }
}
