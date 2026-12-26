import { desc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { products, reviews, users } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/api";
import { summarizeReviews } from "@/lib/reviews";

export async function GET() {
  try {
    await requireAdmin();
    const list = await db.select({
      id: reviews.id, rating: reviews.rating, title: reviews.title, body: reviews.body,
      createdAt: reviews.createdAt, productName: products.name, customerName: users.name,
    }).from(reviews).innerJoin(products, eq(reviews.productId, products.id))
      .innerJoin(users, eq(reviews.userId, users.id)).orderBy(desc(reviews.createdAt)).limit(100);
    return NextResponse.json({ reviews: list });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    await requireAdmin();
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Review id is required." }, { status: 400 });
    await db.transaction(async (tx) => {
      const [review] = await tx.select({ productId: reviews.productId }).from(reviews)
        .where(eq(reviews.id, id)).for("update").limit(1);
      if (!review) return;
      await tx.select({ id: products.id }).from(products).where(eq(products.id, review.productId)).for("update").limit(1);
      await tx.delete(reviews).where(eq(reviews.id, id));
      const ratings = await tx.select({ rating: reviews.rating }).from(reviews).where(eq(reviews.productId, review.productId));
      await tx.update(products).set(summarizeReviews(ratings.map(({ rating }) => rating)))
        .where(eq(products.id, review.productId));
    });
    revalidatePath("/");
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
