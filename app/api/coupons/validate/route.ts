import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  cartItems,
  couponAssignments,
  couponEvents,
  couponRedemptions,
  couponScopes,
  coupons,
  products,
  settings,
} from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { normalizeCouponCode, validateCouponUse, type CouponRule } from "@/lib/coupon-policy";
import { rateLimitMany } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const validateSchema = z.object({
  code: z.string().trim().min(1).max(50),
  buyNowProductId: z.uuid().optional(),
  quantity: z.number().int().min(1).max(20).optional(),
}).superRefine((input, context) => {
  if ((input.buyNowProductId === undefined) !== (input.quantity === undefined)) {
    context.addIssue({ code: "custom", message: "A product and quantity are both required for Buy now checkout." });
  }
});

function requestIp(request: Request) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const input = validateSchema.parse(await request.json());
    if (!await rateLimitMany([`coupon:user:${user.id}`, `coupon:ip:${requestIp(request)}`], 8, 60_000)) {
      return NextResponse.json({ error: "Too many coupon attempts. Please wait a minute and try again." }, { status: 429 });
    }

    const code = normalizeCouponCode(input.code);
    const result = await db.transaction(async (tx) => {
      let cart: {
        id: string; productId: string; categoryId: string; unitPrice: number; shippingPrice: number; quantity: number;
      }[];
      if (input.buyNowProductId && input.quantity) {
        cart = await tx.select({
          id: products.id,
          productId: products.id,
          categoryId: products.categoryId,
          unitPrice: products.price,
          shippingPrice: products.shippingPrice,
          quantity: sql<number>`${input.quantity}`,
        }).from(products).where(and(eq(products.id, input.buyNowProductId), eq(products.isActive, true)));
      } else {
        cart = await tx.select({
          id: cartItems.id,
          productId: products.id,
          categoryId: products.categoryId,
          unitPrice: products.price,
          shippingPrice: products.shippingPrice,
          quantity: cartItems.quantity,
        }).from(cartItems).innerJoin(products, eq(cartItems.productId, products.id))
          .where(and(eq(cartItems.userId, user.id), eq(products.isActive, true)));
      }

      const [coupon] = await tx.select().from(coupons).where(eq(coupons.code, code)).limit(1);
      const [assignment] = coupon
        ? await tx.select({ email: couponAssignments.email, userId: couponAssignments.userId })
          .from(couponAssignments)
          .where(and(eq(couponAssignments.couponId, coupon.id), isNull(couponAssignments.removedAt)))
          .limit(1)
        : [];
      const scopes = coupon
        ? await tx.select({ categoryId: couponScopes.categoryId, productId: couponScopes.productId })
          .from(couponScopes).where(eq(couponScopes.couponId, coupon.id))
        : [];
      const [customerUsage] = coupon
        ? await tx.select({ total: count() }).from(couponRedemptions)
          .where(and(
            eq(couponRedemptions.couponId, coupon.id),
            eq(couponRedemptions.userId, user.id),
            inArray(couponRedemptions.status, ["reserved", "redeemed"]),
          ))
        : [{ total: 0 }];

      const rule: CouponRule | null = coupon ? {
        code: coupon.code,
        kind: coupon.kind,
        type: coupon.type,
        value: coupon.value,
        maxDiscount: coupon.maxDiscount,
        startsAt: coupon.startsAt,
        expiresAt: coupon.expiresAt,
        minOrder: coupon.minOrder,
        maxUses: coupon.maxUses,
        maxUsesPerCustomer: coupon.maxUsesPerCustomer,
        isActive: coupon.isActive,
        archivedAt: coupon.archivedAt,
      } : null;
      const validation = validateCouponUse({
        coupon: rule,
        assignment: assignment ?? null,
        customer: { id: user.id, email: user.email },
        scopes,
        appliesToAll: coupon?.appliesToAll ?? false,
        cart,
        usage: { total: coupon?.usedCount ?? 0, customer: customerUsage?.total ?? 0 },
      });

      if ("error" in validation) {
        await tx.insert(couponEvents).values({
          couponId: coupon?.id ?? null,
          couponCode: coupon?.code ?? null,
          eventType: "failed_attempt",
          actorType: "customer",
          actorUserId: user.id,
          actorEmail: user.email,
          attemptedCode: code,
          reason: validation.error,
        });
        return { error: validation.error };
      }

      const settingsRows = await tx.select().from(settings);
      const config = new Map(settingsRows.map((row) => [row.key, row.value]));
      const subtotal = cart.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
      const itemShipping = cart.reduce((sum, item) => sum + item.shippingPrice * item.quantity, 0);
      const shipping = subtotal >= Number(config.get("free_shipping_threshold") ?? 200000) ? 0 : itemShipping;
      const tax = Math.round(subtotal * Number(config.get("tax_percent") ?? 0) / 100);

      await tx.insert(couponEvents).values({
        couponId: coupon!.id,
        couponCode: coupon!.code,
        eventType: "applied",
        actorType: "customer",
        actorUserId: user.id,
        actorEmail: user.email,
        attemptedCode: code,
        metadata: { discount: validation.discount, eligibleSubtotal: validation.eligibleSubtotal },
      });
      return {
        subtotal,
        shipping,
        tax,
        discount: validation.discount,
        total: Math.max(0, subtotal + shipping + tax - validation.discount),
        code: coupon!.code,
      };
    });

    if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
