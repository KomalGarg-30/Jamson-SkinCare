import { randomUUID } from "node:crypto";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import Razorpay from "razorpay";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  addresses,
  cartItems,
  couponAssignments,
  couponEvents,
  couponRedemptions,
  couponScopes,
  coupons,
  orderItems,
  orders,
  payments,
  productImages,
  products,
  settings,
} from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { getEnv, requireEnv } from "@/lib/env";
import { finalizeReservedStock, paymentExpiryDate, paymentAmountInPaise, removePurchasedItemsFromCart } from "@/lib/payment-service";
import { rateLimitMany } from "@/lib/rate-limit";
import { normalizeCouponCode, validateCouponUse, type CouponRule } from "@/lib/coupon-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const checkoutSchema = z.object({
  addressId: z.uuid(),
  paymentMethod: z.enum(["razorpay", "cod"]),
  couponCode: z.string().trim().max(50).optional(),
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
    const ip = requestIp(request);
    if (!await rateLimitMany([`checkout:user:${user.id}`, `checkout:ip:${ip}`], 10, 60_000)) {
      return NextResponse.json({ error: "Too many checkout attempts. Please wait a minute and try again." }, { status: 429 });
    }
    const input = checkoutSchema.parse(await request.json());
    const idempotencyKey = request.headers.get("idempotency-key")?.trim() || randomUUID();
    if (idempotencyKey.length > 160) return NextResponse.json({ error: "Invalid idempotency key." }, { status: 400 });
    const env = getEnv();
    if (input.paymentMethod === "razorpay" && (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.NEXT_PUBLIC_RAZORPAY_KEY_ID)) {
      return NextResponse.json({ error: "Online payment is temporarily unavailable." }, { status: 503 });
    }
    if (input.paymentMethod === "cod" && !env.COD_ENABLED) {
      return NextResponse.json({ error: "Cash on delivery is not available." }, { status: 400 });
    }

    const existing = await db.select({
      orderId: orders.id, total: orders.total, paymentMethod: orders.paymentMethod, status: orders.status,
      providerOrderId: payments.providerOrderId, paymentStatus: orders.paymentStatus,
    }).from(orders).leftJoin(payments, eq(payments.orderId, orders.id))
      .where(and(eq(orders.userId, user.id), eq(orders.idempotencyKey, idempotencyKey))).limit(1);
    if (existing[0] && existing[0].paymentStatus !== "expired" && existing[0].status !== "cancelled") {
      return NextResponse.json({
        orderId: existing[0].orderId,
        amount: existing[0].total,
        currency: env.CURRENCY,
        razorpayOrderId: existing[0].providerOrderId,
        publicKeyId: input.paymentMethod === "razorpay" ? requireEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID") : null,
      });
    }

    const created = await db.transaction(async (tx) => {
      const [address] = await tx.select().from(addresses)
        .where(and(eq(addresses.id, input.addressId), eq(addresses.userId, user.id))).limit(1);
      if (!address) throw new Error("Select one of your saved delivery addresses.");
      const configRows = await tx.select().from(settings);
      const config = new Map(configRows.map((row) => [row.key, row.value]));
      const shippingThreshold = Number(config.get("free_shipping_threshold") ?? 200000);
      const taxPercent = Number(config.get("tax_percent") ?? 0);
      let cart: {
        cartItemId: string; productId: string; name: string; sku: string; price: number;
        categoryId: string; shippingPrice: number; quantity: number; imageUrl: string | null;
      }[];
      if (input.buyNowProductId && input.quantity) {
        const [product] = await tx.select({
          cartItemId: products.id, productId: products.id, name: products.name, sku: products.sku, price: products.price,
          categoryId: products.categoryId, shippingPrice: products.shippingPrice, imageUrl: productImages.url,
        }).from(products)
          .leftJoin(productImages, and(eq(productImages.productId, products.id), eq(productImages.isMain, true)))
          .where(and(eq(products.id, input.buyNowProductId), eq(products.isActive, true))).limit(1);
        cart = product ? [{ ...product, quantity: input.quantity }] : [];
      } else {
        const [userCart] = await tx.select({ total: count() }).from(cartItems).where(eq(cartItems.userId, user.id));
        if (!userCart?.total) throw new Error("Your cart is empty.");
        cart = await tx.select({
          cartItemId: cartItems.id,
          productId: products.id, name: products.name, sku: products.sku, price: products.price,
          categoryId: products.categoryId, shippingPrice: products.shippingPrice, quantity: cartItems.quantity, imageUrl: productImages.url,
        }).from(cartItems).innerJoin(products, eq(cartItems.productId, products.id))
          .leftJoin(productImages, and(eq(productImages.productId, products.id), eq(productImages.isMain, true)))
          .where(and(eq(cartItems.userId, user.id), eq(products.isActive, true)));
      }
      if (!cart.length) throw new Error(input.buyNowProductId ? "This product is no longer available." : "Your cart is empty.");
      const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
      const itemShipping = cart.reduce((sum, item) => sum + item.shippingPrice * item.quantity, 0);
      const shipping = subtotal >= shippingThreshold ? 0 : itemShipping;
      const tax = Math.round(subtotal * taxPercent / 100);
      let discount = 0;
      let coupon: typeof coupons.$inferSelect | undefined;
      let couponAllocations = new Map<string, number>();
      let couponOwner: { email: string; userId: string | null } | undefined;
      if (input.couponCode) {
        const code = normalizeCouponCode(input.couponCode);
        const [found] = await tx.select().from(coupons)
          .where(eq(coupons.code, code)).for("update").limit(1);
        const [assignment] = found
          ? await tx.select({ email: couponAssignments.email, userId: couponAssignments.userId })
            .from(couponAssignments)
            .where(and(eq(couponAssignments.couponId, found.id), isNull(couponAssignments.removedAt)))
            .limit(1)
          : [];
        const scopes = found
          ? await tx.select({ categoryId: couponScopes.categoryId, productId: couponScopes.productId })
            .from(couponScopes).where(eq(couponScopes.couponId, found.id))
          : [];
        const [customerUsage] = found
          ? await tx.select({ total: count() }).from(couponRedemptions)
            .where(and(
              eq(couponRedemptions.couponId, found.id),
              eq(couponRedemptions.userId, user.id),
              inArray(couponRedemptions.status, ["reserved", "redeemed"]),
            ))
          : [{ total: 0 }];
        const rule: CouponRule | null = found ? {
          code: found.code,
          kind: found.kind,
          type: found.type,
          value: found.value,
          maxDiscount: found.maxDiscount,
          startsAt: found.startsAt,
          expiresAt: found.expiresAt,
          minOrder: found.minOrder,
          maxUses: found.maxUses,
          maxUsesPerCustomer: found.maxUsesPerCustomer,
          isActive: found.isActive,
          archivedAt: found.archivedAt,
        } : null;
        const validation = validateCouponUse({
          coupon: rule,
          assignment: assignment ?? null,
          customer: { id: user.id, email: user.email },
          scopes,
          appliesToAll: found?.appliesToAll ?? false,
          cart: cart.map((item) => ({
            id: item.cartItemId,
            productId: item.productId,
            categoryId: item.categoryId,
            unitPrice: item.price,
            quantity: item.quantity,
          })),
          usage: { total: found?.usedCount ?? 0, customer: customerUsage?.total ?? 0 },
        });
        if ("error" in validation) {
          await tx.insert(couponEvents).values({
            couponId: found?.id ?? null,
            couponCode: found?.code ?? null,
            eventType: "failed_attempt",
            actorType: "customer",
            actorUserId: user.id,
            actorEmail: user.email,
            attemptedCode: code,
            reason: validation.error,
          });
          return { error: validation.error } as const;
        }
        coupon = found;
        couponOwner = assignment ?? undefined;
        discount = validation.discount;
        couponAllocations = new Map(validation.lines.map((line) => [line.id, line.couponDiscount]));
        await tx.update(coupons).set({
          usedCount: sql`${coupons.usedCount} + 1`,
          updatedAt: new Date(),
        }).where(eq(coupons.id, found!.id));
      }
      const codCharge = input.paymentMethod === "cod" ? env.COD_EXTRA_CHARGE : 0;
      const total = paymentAmountInPaise(Math.max(0, subtotal + shipping + tax + codCharge - discount));
      if (input.paymentMethod === "cod" && total > env.COD_MAX_ORDER_AMOUNT) {
        throw new Error("Cash on delivery is not available for orders above the COD limit.");
      }
      const serviceable = config.get("cod_serviceable_pincodes")?.split(",").map((value) => value.trim()).filter(Boolean);
      if (input.paymentMethod === "cod" && serviceable?.length && !serviceable.includes(address.pincode)) {
        throw new Error("Cash on delivery is not available for this pincode.");
      }
      const orderId = randomUUID();
      const reservedUntil = input.paymentMethod === "razorpay" ? paymentExpiryDate() : null;
      for (const item of cart) {
        const [reserved] = await tx.update(products).set({
          reservedStock: sql`${products.reservedStock} + ${item.quantity}`,
          updatedAt: new Date(),
        }).where(and(
          eq(products.id, item.productId),
          sql`${products.stock} - ${products.reservedStock} >= ${item.quantity}`,
        )).returning({ id: products.id });
        if (!reserved) throw new Error(`Not enough stock remains for ${item.name}. Please update your cart.`);
      }
      await tx.insert(orders).values({
        id: orderId, userId: user.id, addressId: address.id,
        status: input.paymentMethod === "cod" ? "confirmed" : "pending_payment",
        paymentStatus: input.paymentMethod === "cod" ? "created" : "created",
        paymentMethod: input.paymentMethod, reservedUntil, idempotencyKey,
        subtotal, shipping, tax, discount, total, couponId: coupon?.id ?? null, couponCode: coupon?.code ?? null,
        shippingAddress: { name: address.name, phone: address.phone, line1: address.line1, line2: address.line2, city: address.city, state: address.state, pincode: address.pincode, country: address.country },
      });
      await tx.insert(orderItems).values(cart.map((item) => ({
        orderId, productId: item.productId, productName: item.name, sku: item.sku,
        quantity: item.quantity, unitPrice: item.price,
        couponDiscount: couponAllocations.get(item.cartItemId) ?? 0,
        couponEligibleSubtotal: couponAllocations.has(item.cartItemId) ? item.price * item.quantity : 0,
        imageUrl: item.imageUrl,
      })));
      if (coupon) {
        const now = new Date();
        await tx.insert(couponRedemptions).values({
          couponId: coupon.id,
          orderId,
          userId: user.id,
          code: coupon.code,
          ownerUserId: couponOwner?.userId ?? null,
          ownerEmail: couponOwner?.email ?? null,
          eligibleSubtotal: cart.reduce((sum, item) => sum + (couponAllocations.has(item.cartItemId) ? item.price * item.quantity : 0), 0),
          discountAmount: discount,
          status: input.paymentMethod === "cod" ? "redeemed" : "reserved",
          redeemedAt: input.paymentMethod === "cod" ? now : null,
        });
        await tx.insert(couponEvents).values({
          couponId: coupon.id,
          couponCode: coupon.code,
          eventType: "applied",
          actorType: "customer",
          actorUserId: user.id,
          actorEmail: user.email,
          orderId,
          metadata: { discount, eligibleSubtotal: cart.reduce((sum, item) => sum + (couponAllocations.has(item.cartItemId) ? item.price * item.quantity : 0), 0) },
        });
        if (input.paymentMethod === "cod") {
          await tx.insert(couponEvents).values({
            couponId: coupon.id,
            couponCode: coupon.code,
            eventType: "redeemed",
            actorType: "system",
            orderId,
          });
        }
      }
      const [payment] = await tx.insert(payments).values({
        orderId, userId: user.id, provider: input.paymentMethod, amount: total, status: input.paymentMethod === "cod" ? "created" : "created",
      }).returning({ id: payments.id });
      if (input.paymentMethod === "cod") {
        await finalizeReservedStock(tx, orderId);
        await tx.update(orders).set({ reservedUntil: null, paymentStatus: "created", updatedAt: new Date() }).where(eq(orders.id, orderId));
        await removePurchasedItemsFromCart(tx, orderId, user.id);
      }
      return { orderId, total, paymentId: payment.id };
    });

    if ("error" in created) return NextResponse.json({ error: created.error }, { status: 400 });
    if (input.paymentMethod === "cod") {
      return NextResponse.json({ orderId: created.orderId, amount: created.total, currency: env.CURRENCY, razorpayOrderId: null, publicKeyId: null }, { status: 201 });
    }
    const razorpay = new Razorpay({ key_id: requireEnv("RAZORPAY_KEY_ID"), key_secret: requireEnv("RAZORPAY_KEY_SECRET") });
    const gatewayOrder = await razorpay.orders.create({
      amount: created.total, currency: env.CURRENCY, receipt: created.orderId.slice(0, 40),
      notes: { orderId: created.orderId, userId: user.id },
    });
    await db.update(payments).set({ providerOrderId: gatewayOrder.id, updatedAt: new Date() }).where(eq(payments.id, created.paymentId));
    return NextResponse.json({
      orderId: created.orderId, amount: created.total, currency: env.CURRENCY,
      razorpayOrderId: gatewayOrder.id, publicKeyId: requireEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID"),
    }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
