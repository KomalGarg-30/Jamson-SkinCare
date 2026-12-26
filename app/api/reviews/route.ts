import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { orderItems, orders, products, reviews } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/api";
import { reviewSubmissionSchema, summarizeReviews } from "@/lib/reviews";
import { z } from "zod";

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const productId = new URL(request.url).searchParams.get("productId");
    const parsedProductId = z.uuid().safeParse(productId);
    if (!parsedProductId.success) return NextResponse.json({ error: "Product id is required." }, { status: 400 });
    const [eligibleOrders, existingReviews] = await Promise.all([
      db.select({ id: orders.id, createdAt: orders.createdAt })
        .from(orderItems).innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(and(eq(orders.userId, user.id), eq(orders.paymentStatus, "paid"), eq(orderItems.productId, parsedProductId.data))),
      db.select({ orderId: reviews.orderId }).from(reviews)
        .where(and(eq(reviews.productId, parsedProductId.data), eq(reviews.userId, user.id))),
    ]);
    const reviewedOrderIds = new Set(existingReviews.flatMap(({ orderId }) => orderId ? [orderId] : []));
    return NextResponse.json({
      orders: eligibleOrders.filter((order) => !reviewedOrderIds.has(order.id)),
      hasReviewed: existingReviews.length > 0,
      hasCommunityReview: existingReviews.some(({ orderId }) => orderId === null),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const data = reviewSubmissionSchema.parse(await request.json());
    if (data.orderId) {
      const [purchase] = await db.select({ id: orderItems.id }).from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(and(eq(orders.id, data.orderId), eq(orders.userId, user.id),
          eq(orderItems.productId, data.productId), eq(orders.paymentStatus, "paid")))
        .limit(1);
      if (!purchase) return NextResponse.json({ error: "That paid order does not include this product." }, { status: 403 });
    } else {
      const [existingReview] = await db.select({ id: reviews.id }).from(reviews).where(and(
        eq(reviews.productId, data.productId), eq(reviews.userId, user.id), isNull(reviews.orderId),
      )).limit(1);
      if (existingReview) return NextResponse.json({ error: "You have already submitted a review for this product." }, { status: 409 });
    }
    const review = await db.transaction(async (tx) => {
      await tx.select({ id: products.id }).from(products).where(eq(products.id, data.productId)).for("update").limit(1);
      const [createdReview] = await tx.insert(reviews).values({
        ...data, orderId: data.orderId ?? null, userId: user.id, isApproved: true,
      }).returning();
      const ratings = await tx.select({ rating: reviews.rating }).from(reviews).where(eq(reviews.productId, data.productId));
      await tx.update(products).set(summarizeReviews(ratings.map(({ rating }) => rating)))
        .where(eq(products.id, data.productId));
      return createdReview;
    });
    revalidatePath("/");
    return NextResponse.json({ review, message: "Thanks! Your review is live." }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser();
    const parsedId = z.uuid().safeParse(new URL(request.url).searchParams.get("id"));
    if (!parsedId.success) return NextResponse.json({ error: "Review id is required." }, { status: 400 });
    const review = await db.transaction(async (tx) => {
      const [existingReview] = await tx.select({ productId: reviews.productId }).from(reviews)
        .where(and(eq(reviews.id, parsedId.data), eq(reviews.userId, user.id))).for("update").limit(1);
      if (!existingReview) return null;
      await tx.select({ id: products.id }).from(products).where(eq(products.id, existingReview.productId)).for("update").limit(1);
      await tx.delete(reviews).where(eq(reviews.id, parsedId.data));
      const ratings = await tx.select({ rating: reviews.rating }).from(reviews).where(eq(reviews.productId, existingReview.productId));
      await tx.update(products).set(summarizeReviews(ratings.map(({ rating }) => rating)))
        .where(eq(products.id, existingReview.productId));
      return existingReview;
    });
    if (!review) return NextResponse.json({ error: "Review not found." }, { status: 404 });
    revalidatePath("/");
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
