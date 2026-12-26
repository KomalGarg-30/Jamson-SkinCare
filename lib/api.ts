import { NextResponse } from "next/server";
import { ZodError } from "zod";

function databaseErrorDetails(error: unknown) {
  const visited = new Set<object>();
  let current = error;
  while (typeof current === "object" && current !== null && !visited.has(current)) {
    visited.add(current);
    const record = current as Record<string, unknown>;
    if (typeof record.code === "string") {
      return {
        code: record.code,
        constraint: typeof record.constraint === "string" ? record.constraint : null,
      };
    }
    current = record.cause;
  }
  return null;
}

export function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Something went wrong.";
  const databaseError = databaseErrorDetails(error);
  if (message === "UNAUTHORIZED") return NextResponse.json({ error: "Please sign in to continue." }, { status: 401 });
  if (message === "FORBIDDEN") return NextResponse.json({ error: "You do not have permission to do that." }, { status: 403 });
  if (message.startsWith("Store configuration is incomplete") || message.includes(" is required for this feature.") ||
      message.startsWith("DATABASE_URL is required.") || message.startsWith("Image uploads are not configured.") ||
      message.startsWith("Email is not configured.")) {
    return NextResponse.json({ error: message }, { status: 503 });
  }
  if (error instanceof ZodError) {
    return NextResponse.json({ error: error.issues[0]?.message || "Please check the information you entered." }, { status: 400 });
  }
  if (error instanceof SyntaxError) {
    return NextResponse.json({ error: "The request body must be valid JSON." }, { status: 400 });
  }
  if (message.startsWith("Not enough stock remains") || message.startsWith("That coupon has reached its usage limit") ||
      message.startsWith("Only pending or confirmed orders can be cancelled") ||
      message.startsWith("Select one of your saved delivery addresses") ||
      message.startsWith("Your cart is empty") ||
      message.startsWith("That coupon is invalid") ||
      message.startsWith("Cash on delivery is not available")) {
    return NextResponse.json({ error: message }, { status: 409 });
  }
  if (databaseError?.code === "23505") {
    if (databaseError.constraint === "products_sku_unique") {
      return NextResponse.json({ error: "That SKU is already in use. Choose a unique SKU." }, { status: 409 });
    }
    if (databaseError.constraint === "products_slug_unique") {
      return NextResponse.json({ error: "That product slug is already in use. Choose a unique slug." }, { status: 409 });
    }
    if (databaseError.constraint === "reviews_purchase_idx") {
      return NextResponse.json({ error: "You have already submitted a review for that purchase." }, { status: 409 });
    }
    if (databaseError.constraint === "reviews_unverified_idx") {
      return NextResponse.json({ error: "You have already submitted a review for this product." }, { status: 409 });
    }
    return NextResponse.json({ error: "A record with these details already exists. Check unique fields and try again." }, { status: 409 });
  }
  if (databaseError?.code === "23503") {
    return NextResponse.json({ error: "That change conflicts with existing store data. Check related records and try again." }, { status: 409 });
  }
  if (databaseError?.code === "23514") {
    return NextResponse.json({ error: "The submitted values do not meet the store's data requirements." }, { status: 400 });
  }
  if (databaseError?.code === "42703" || databaseError?.code === "42P01") {
    console.error("Database schema is behind the application schema:", error);
    return NextResponse.json({
      error: "We couldn't complete your request right now. Please try again later.",
    }, { status: 503 });
  }
  console.error("API request failed:", error);
  return NextResponse.json({ error: "Something went wrong while processing your request. Please try again." }, { status: 500 });
}
