import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { categories, products } from "@/db/schema";
import { requireAdmin } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { db } from "@/lib/db";

export async function GET() {
  try {
    await requireAdmin();
    const [categoryRows, productRows] = await Promise.all([
      db.select({ id: categories.id, name: categories.name }).from(categories)
        .where(eq(categories.isActive, true)).orderBy(asc(categories.name)),
      db.select({
        id: products.id, name: products.name, sku: products.sku, categoryId: products.categoryId,
      }).from(products).where(eq(products.isActive, true)).orderBy(asc(products.name)).limit(2000),
    ]);
    return NextResponse.json({ categories: categoryRows, products: productRows });
  } catch (error) {
    return errorResponse(error);
  }
}
