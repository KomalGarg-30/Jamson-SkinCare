import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { cartItems, products, settings } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse } from "@/lib/api";
import { addCartSchema } from "@/lib/validation";
import { z } from "zod";

const buyNowSelectionSchema = z.object({
  productId: z.uuid(),
  quantity: z.coerce.number().int().min(1).max(20),
});

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const productId = params.get("buyNowProductId");
    const quantity = params.get("quantity");
    type CartItem = {
      id: string; quantity: number; productId: string; name: string; slug: string; price: number;
      shippingPrice: number; stock: number; image: string | null;
    };
    let distinctItems: CartItem[];
    if (productId !== null) {
      const selection = buyNowSelectionSchema.safeParse({ productId, quantity: quantity ?? "1" });
      if (!selection.success) return NextResponse.json({ error: "This Buy now selection is invalid." }, { status: 400 });
      const [product] = await db.select({
        id: products.id, productId: products.id, name: products.name, slug: products.slug,
        price: products.price, shippingPrice: products.shippingPrice, stock: products.stock,
        reservedStock: products.reservedStock,
        image: sql<string | null>`(SELECT url FROM product_images WHERE product_id = ${products.id} ORDER BY is_main DESC, position ASC, created_at ASC, id ASC LIMIT 1)`,
      }).from(products).where(and(eq(products.id, selection.data.productId), eq(products.isActive, true))).limit(1);
      if (!product) return NextResponse.json({ error: "This product is no longer available." }, { status: 404 });
      if (product.stock - product.reservedStock < selection.data.quantity) {
        return NextResponse.json({ error: `Only ${Math.max(0, product.stock - product.reservedStock)} item(s) are currently available.` }, { status: 409 });
      }
      distinctItems = [{
        id: product.id, quantity: selection.data.quantity, productId: product.productId, name: product.name,
        slug: product.slug, price: product.price, shippingPrice: product.shippingPrice, stock: product.stock, image: product.image,
      }];
    } else {
      if (quantity !== null) return NextResponse.json({ error: "A product is required for this Buy now selection." }, { status: 400 });
      const items = await db.select({
        id: cartItems.id, quantity: cartItems.quantity, productId: products.id, name: products.name,
        slug: products.slug, price: products.price, shippingPrice: products.shippingPrice, stock: products.stock,
        image: sql<string | null>`(SELECT url FROM product_images WHERE product_id = ${products.id} ORDER BY is_main DESC, position ASC, created_at ASC, id ASC LIMIT 1)`,
      }).from(cartItems).innerJoin(products, eq(cartItems.productId, products.id))
        .where(and(eq(cartItems.userId, user.id), eq(products.isActive, true)));
      distinctItems = Array.from(new Map(items.map((item) => [item.id, item])).values());
    }
    const subtotal = distinctItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const configRows = await db.select().from(settings);
    const config = new Map(configRows.map((row) => [row.key, row.value]));
    const itemShipping = distinctItems.reduce((sum, item) => sum + item.shippingPrice * item.quantity, 0);
    const shipping = subtotal >= Number(config.get("free_shipping_threshold") ?? 200000) ? 0 : itemShipping;
    const tax = Math.round(subtotal * Number(config.get("tax_percent") ?? 0) / 100);
    return NextResponse.json({ items: distinctItems, subtotal, shipping, tax, total: subtotal + shipping + tax });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const data = addCartSchema.parse(await request.json());
    const [product] = await db.select({
      id: products.id, stock: products.stock,
    }).from(products).where(and(eq(products.id, data.productId), eq(products.isActive, true))).limit(1);
    if (!product) return NextResponse.json({ error: "This product is no longer available." }, { status: 404 });
    const [existing] = await db.select().from(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.productId, data.productId))).limit(1);
    const quantity = (existing?.quantity ?? 0) + data.quantity;
    if (quantity > product.stock) return NextResponse.json({ error: `Only ${product.stock} item(s) are currently in stock.` }, { status: 409 });
    if (existing) {
      await db.update(cartItems).set({ quantity, updatedAt: new Date() }).where(eq(cartItems.id, existing.id));
    } else {
      await db.insert(cartItems).values({ userId: user.id, productId: data.productId, quantity });
    }
    return NextResponse.json({ success: true, quantity });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireUser();
    const body: unknown = await request.json();
    if (typeof body !== "object" || body === null || !("id" in body) || !("quantity" in body) ||
        typeof body.id !== "string" || typeof body.quantity !== "number" || !Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 20) {
      return NextResponse.json({ error: "Choose a quantity between 1 and 20." }, { status: 400 });
    }
    const [item] = await db.select({ id: cartItems.id, stock: products.stock })
      .from(cartItems).innerJoin(products, eq(cartItems.productId, products.id))
      .where(and(eq(cartItems.id, body.id), eq(cartItems.userId, user.id))).limit(1);
    if (!item) return NextResponse.json({ error: "Cart item not found." }, { status: 404 });
    if (body.quantity > item.stock) return NextResponse.json({ error: `Only ${item.stock} item(s) are in stock.` }, { status: 409 });
    await db.update(cartItems).set({ quantity: body.quantity, updatedAt: new Date() }).where(eq(cartItems.id, item.id));
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireUser();
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "Cart item id is required." }, { status: 400 });
    await db.delete(cartItems).where(and(eq(cartItems.id, id), eq(cartItems.userId, user.id)));
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
