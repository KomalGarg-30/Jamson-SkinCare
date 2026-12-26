import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
};

export const userRole = pgEnum("user_role", ["user", "admin", "doctor"]);
export const emailOtpPurpose = pgEnum("email_otp_purpose", ["signup", "password_reset"]);
export const orderStatus = pgEnum("order_status", ["pending", "pending_payment", "confirmed", "shipped", "delivered", "cancelled", "payment_review"]);
export const paymentStatus = pgEnum("payment_status", ["created", "pending", "authorized", "captured", "paid", "collected", "failed", "expired", "refunded"]);
export const returnStatus = pgEnum("return_status", ["requested", "approved", "rejected", "picked_up", "received", "refunded"]);
export const couponKind = pgEnum("coupon_kind", ["influencer", "personal"]);
export const couponDiscountType = pgEnum("coupon_discount_type", ["percentage", "fixed"]);
export const couponRedemptionStatus = pgEnum("coupon_redemption_status", ["reserved", "redeemed", "released"]);

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 120 }).notNull(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  emailVerified: boolean("email_verified").default(true).notNull(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  passwordHash: text("password_hash").notNull(),
  phone: varchar("phone", { length: 30 }),
  role: userRole("role").default("user").notNull(),
  isBlocked: boolean("is_blocked").default(false).notNull(),
  sessionVersion: integer("session_version").default(0).notNull(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [index("users_role_idx").on(table.role)]);

export const addresses = pgTable("addresses", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 120 }).notNull(),
  phone: varchar("phone", { length: 30 }).notNull(),
  line1: varchar("line1", { length: 255 }).notNull(),
  line2: varchar("line2", { length: 255 }),
  city: varchar("city", { length: 100 }).notNull(),
  state: varchar("state", { length: 100 }).notNull(),
  pincode: varchar("pincode", { length: 20 }).notNull(),
  country: varchar("country", { length: 100 }).default("India").notNull(),
  isDefault: boolean("is_default").default(false).notNull(),
  ...timestamps,
}, (table) => [
  index("addresses_user_idx").on(table.userId),
  uniqueIndex("addresses_one_default_per_user_idx").on(table.userId).where(sql`${table.isDefault}`),
]);

export const categories = pgTable("categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 100 }).notNull().unique(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  description: text("description"),
  imageUrl: text("image_url"),
  isActive: boolean("is_active").default(true).notNull(),
  ...timestamps,
});

export const products = pgTable("products", {
  id: uuid("id").defaultRandom().primaryKey(),
  categoryId: uuid("category_id").notNull().references(() => categories.id, { onDelete: "restrict" }),
  name: varchar("name", { length: 200 }).notNull(),
  slug: varchar("slug", { length: 220 }).notNull().unique(),
  description: text("description").notNull(),
  ingredients: text("ingredients"),
  howToUse: text("how_to_use"),
  brand: varchar("brand", { length: 100 }).notNull(),
  price: integer("price").notNull(),
  shippingPrice: integer("shipping_price").default(0).notNull(),
  sku: varchar("sku", { length: 80 }).notNull().unique(),
  stock: integer("stock").default(0).notNull(),
  reservedStock: integer("reserved_stock").default(0).notNull(),
  rating: integer("rating").default(0).notNull(),
  reviewCount: integer("review_count").default(0).notNull(),
  featured: boolean("featured").default(false).notNull(),
  isActive: boolean("is_active").default(true).notNull(),
  tags: text("tags").array().default([]).notNull(),
  ...timestamps,
}, (table) => [
  index("products_category_idx").on(table.categoryId),
  index("products_active_idx").on(table.isActive),
  check("products_price_positive", sql`${table.price} > 0`),
  check("products_shipping_price_nonnegative", sql`${table.shippingPrice} >= 0`),
  check("products_stock_nonnegative", sql`${table.stock} >= 0`),
  check("products_reserved_stock_nonnegative", sql`${table.reservedStock} >= 0`),
  check("products_rating_range", sql`${table.rating} BETWEEN 0 AND 500`),
]);

export const coupons = pgTable("coupons", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: varchar("code", { length: 50 }).notNull(),
  kind: couponKind("kind").default("influencer").notNull(),
  type: couponDiscountType("type").notNull(),
  value: integer("value").notNull(),
  maxDiscount: integer("max_discount"),
  startsAt: timestamp("starts_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  minOrder: integer("min_order").default(0).notNull(),
  appliesToAll: boolean("applies_to_all").default(true).notNull(),
  maxUses: integer("max_uses"),
  usedCount: integer("used_count").default(0).notNull(),
  maxUsesPerCustomer: integer("max_uses_per_customer"),
  isActive: boolean("is_active").default(true).notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  expiredAtLoggedAt: timestamp("expired_at_logged_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex("coupons_code_lower_unique_idx").on(sql`lower(${table.code})`),
  check("coupons_value_positive", sql`${table.value} > 0`),
  check("coupons_percentage_range", sql`${table.type} <> 'percentage' OR ${table.value} BETWEEN 1 AND 100`),
  check("coupons_max_discount_positive", sql`${table.maxDiscount} IS NULL OR ${table.maxDiscount} > 0`),
  check("coupons_min_order_nonnegative", sql`${table.minOrder} >= 0`),
  check("coupons_max_uses_positive", sql`${table.maxUses} IS NULL OR ${table.maxUses} > 0`),
  check("coupons_used_count_nonnegative", sql`${table.usedCount} >= 0`),
  check("coupons_customer_limit_positive", sql`${table.maxUsesPerCustomer} IS NULL OR ${table.maxUsesPerCustomer} > 0`),
  check("coupons_validity_order", sql`${table.expiresAt} > ${table.startsAt}`),
]);

export const couponAssignments = pgTable("coupon_assignments", {
  id: uuid("id").defaultRandom().primaryKey(),
  couponId: uuid("coupon_id").notNull().references(() => coupons.id, { onDelete: "restrict" }),
  email: varchar("email", { length: 255 }).notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  assignedBy: uuid("assigned_by").references(() => users.id, { onDelete: "set null" }),
  assignedAt: timestamp("assigned_at", { withTimezone: true }).defaultNow().notNull(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
}, (table) => [
  uniqueIndex("coupon_assignments_current_coupon_idx").on(table.couponId).where(sql`${table.removedAt} IS NULL`),
  index("coupon_assignments_user_idx").on(table.userId, table.removedAt),
  index("coupon_assignments_email_idx").on(table.email, table.removedAt),
]);

export const couponScopes = pgTable("coupon_scopes", {
  id: uuid("id").defaultRandom().primaryKey(),
  couponId: uuid("coupon_id").notNull().references(() => coupons.id, { onDelete: "restrict" }),
  categoryId: uuid("category_id").references(() => categories.id, { onDelete: "cascade" }),
  productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
}, (table) => [
  uniqueIndex("coupon_scopes_category_unique_idx").on(table.couponId, table.categoryId).where(sql`${table.categoryId} IS NOT NULL`),
  uniqueIndex("coupon_scopes_product_unique_idx").on(table.couponId, table.productId).where(sql`${table.productId} IS NOT NULL`),
  check("coupon_scopes_one_target_check", sql`(${table.categoryId} IS NULL) <> (${table.productId} IS NULL)`),
]);

export const productImages = pgTable("product_images", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  fileId: text("file_id"),
  altText: varchar("alt_text", { length: 255 }).notNull().default(""),
  position: integer("position").default(0).notNull(),
  isMain: boolean("is_main").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("product_images_product_position_idx").on(table.productId, table.position),
  uniqueIndex("product_images_file_id_unique_idx").on(table.fileId).where(sql`${table.fileId} IS NOT NULL`),
  uniqueIndex("product_images_one_main_per_product_idx").on(table.productId).where(sql`${table.isMain}`),
]);

export const cartItems = pgTable("cart_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  quantity: integer("quantity").notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("cart_items_user_product_idx").on(table.userId, table.productId),
  index("cart_items_user_idx").on(table.userId),
  check("cart_items_quantity_positive", sql`${table.quantity} BETWEEN 1 AND 20`),
]);

export const wishlistItems = pgTable("wishlist_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  ...timestamps,
}, (table) => [uniqueIndex("wishlist_user_product_idx").on(table.userId, table.productId)]);

export const orders = pgTable("orders", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  addressId: uuid("address_id").references(() => addresses.id, { onDelete: "set null" }),
  status: orderStatus("status").default("pending").notNull(),
  paymentStatus: paymentStatus("payment_status").default("pending").notNull(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  paymentMethod: varchar("payment_method", { length: 30 }).notNull(),
  reservedUntil: timestamp("reserved_until", { withTimezone: true }),
  idempotencyKey: varchar("idempotency_key", { length: 160 }),
  subtotal: integer("subtotal").notNull(),
  shipping: integer("shipping").notNull(),
  tax: integer("tax").notNull(),
  discount: integer("discount").default(0).notNull(),
  total: integer("total").notNull(),
  couponId: uuid("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
  couponCode: varchar("coupon_code", { length: 50 }),
  shippingAddress: jsonb("shipping_address").notNull(),
  ...timestamps,
}, (table) => [
  index("orders_user_idx").on(table.userId),
  index("orders_status_idx").on(table.status),
  index("orders_created_idx").on(table.createdAt),
  uniqueIndex("orders_user_idempotency_idx").on(table.userId, table.idempotencyKey).where(sql`${table.idempotencyKey} IS NOT NULL`),
  check("orders_amounts_nonnegative", sql`${table.subtotal} >= 0 AND ${table.shipping} >= 0 AND ${table.tax} >= 0 AND ${table.discount} >= 0 AND ${table.total} >= 0`),
]);

export const orderItems = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
  productName: varchar("product_name", { length: 200 }).notNull(),
  sku: varchar("sku", { length: 80 }).notNull(),
  quantity: integer("quantity").notNull(),
  unitPrice: integer("unit_price").notNull(),
  couponDiscount: integer("coupon_discount").default(0).notNull(),
  couponEligibleSubtotal: integer("coupon_eligible_subtotal").default(0).notNull(),
  imageUrl: text("image_url"),
  ...timestamps,
}, (table) => [
  index("order_items_order_idx").on(table.orderId),
  check("order_items_quantity_positive", sql`${table.quantity} > 0`),
  check("order_items_unit_price_nonnegative", sql`${table.unitPrice} >= 0`),
  check("order_items_coupon_amounts_nonnegative", sql`${table.couponDiscount} >= 0 AND ${table.couponEligibleSubtotal} >= 0`),
]);

export const payments = pgTable("payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  provider: varchar("provider", { length: 30 }).notNull(),
  providerOrderId: varchar("provider_order_id", { length: 120 }),
  providerPaymentId: varchar("provider_payment_id", { length: 120 }),
  providerPaymentMethod: varchar("provider_payment_method", { length: 40 }),
  signature: text("signature"),
  amount: integer("amount").notNull(),
  status: paymentStatus("status").default("pending").notNull(),
  failureReason: text("failure_reason"),
  refundedAmount: integer("refunded_amount").default(0).notNull(),
  ...timestamps,
}, (table) => [
  index("payments_order_idx").on(table.orderId),
  index("payments_user_idx").on(table.userId),
  index("payments_provider_payment_idx").on(table.providerPaymentId),
  uniqueIndex("payments_provider_order_idx").on(table.providerOrderId).where(sql`${table.providerOrderId} IS NOT NULL`),
]);

export const reviews = pgTable("reviews", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "cascade" }),
  rating: integer("rating").notNull(),
  title: varchar("title", { length: 160 }),
  body: text("body").notNull(),
  isApproved: boolean("is_approved").default(true).notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex("reviews_purchase_idx").on(table.productId, table.userId, table.orderId),
  uniqueIndex("reviews_unverified_idx").on(table.productId, table.userId).where(sql`${table.orderId} IS NULL`),
  check("reviews_rating_range", sql`${table.rating} BETWEEN 1 AND 5`),
]);

export const returns = pgTable("returns", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  reason: varchar("reason", { length: 100 }).notNull(),
  comment: text("comment"),
  photos: jsonb("photos").$type<string[]>().default([]).notNull(),
  status: returnStatus("status").default("requested").notNull(),
  refundAmount: integer("refund_amount").default(0).notNull(),
  providerRefundId: varchar("provider_refund_id", { length: 120 }),
  refundRequestedAt: timestamp("refund_requested_at", { withTimezone: true }),
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  adminNotes: text("admin_notes"),
  stockRestored: boolean("stock_restored").default(false).notNull(),
  ...timestamps,
}, (table) => [
  index("returns_user_idx").on(table.userId),
  index("returns_order_idx").on(table.orderId),
  index("returns_status_idx").on(table.status),
]);

export const returnItems = pgTable("return_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  returnId: uuid("return_id").notNull().references(() => returns.id, { onDelete: "cascade" }),
  orderItemId: uuid("order_item_id").notNull().references(() => orderItems.id, { onDelete: "restrict" }),
  quantity: integer("quantity").notNull(),
  couponDiscountAmount: integer("coupon_discount_amount").default(0).notNull(),
  ...timestamps,
}, (table) => [
  index("return_items_return_idx").on(table.returnId),
  check("return_items_quantity_positive", sql`${table.quantity} > 0`),
  check("return_items_coupon_discount_nonnegative", sql`${table.couponDiscountAmount} >= 0`),
]);

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
  action: varchar("action", { length: 80 }).notNull(),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  ...timestamps,
}, (table) => [
  index("audit_logs_target_idx").on(table.targetUserId, table.createdAt),
  index("audit_logs_actor_idx").on(table.actorUserId, table.createdAt),
]);

export const couponRedemptions = pgTable("coupon_redemptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  couponId: uuid("coupon_id").notNull().references(() => coupons.id, { onDelete: "restrict" }),
  orderId: uuid("order_id").notNull().unique().references(() => orders.id, { onDelete: "restrict" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  code: varchar("code", { length: 50 }).notNull(),
  ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  ownerEmail: varchar("owner_email", { length: 255 }),
  eligibleSubtotal: integer("eligible_subtotal").notNull(),
  discountAmount: integer("discount_amount").notNull(),
  status: couponRedemptionStatus("status").default("reserved").notNull(),
  redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index("coupon_redemptions_coupon_status_idx").on(table.couponId, table.status),
  index("coupon_redemptions_user_status_idx").on(table.couponId, table.userId, table.status),
  index("coupon_redemptions_owner_idx").on(table.ownerUserId, table.status),
  check("coupon_redemptions_amounts_nonnegative", sql`${table.eligibleSubtotal} >= 0 AND ${table.discountAmount} >= 0`),
]);

export const couponEvents = pgTable("coupon_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  couponId: uuid("coupon_id").references(() => coupons.id, { onDelete: "set null" }),
  couponCode: varchar("coupon_code", { length: 50 }),
  eventType: varchar("event_type", { length: 40 }).notNull(),
  actorType: varchar("actor_type", { length: 20 }).default("system").notNull(),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorEmail: varchar("actor_email", { length: 255 }),
  targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  attemptedCode: varchar("attempted_code", { length: 50 }),
  reason: text("reason"),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("coupon_events_coupon_created_idx").on(table.couponId, table.createdAt),
  index("coupon_events_actor_created_idx").on(table.actorUserId, table.createdAt),
  index("coupon_events_order_idx").on(table.orderId),
]);

export const banners = pgTable("banners", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: varchar("title", { length: 160 }).notNull(),
  subtitle: text("subtitle"),
  imageUrl: text("image_url").notNull(),
  linkUrl: text("link_url"),
  isActive: boolean("is_active").default(true).notNull(),
  position: integer("position").default(0).notNull(),
  ...timestamps,
});

export const settings = pgTable("settings", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: text("value").notNull(),
  ...timestamps,
});

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [index("reset_tokens_user_idx").on(table.userId)]);

export const emailOtps = pgTable("email_otps", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  purpose: emailOtpPurpose("purpose").notNull(),
  otpHash: text("otp_hash").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull(),
  resendCount: integer("resend_count").default(0).notNull(),
  resendWindowStart: timestamp("resend_window_start", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("email_otps_email_purpose_idx").on(table.email, table.purpose),
  index("email_otps_expires_at_idx").on(table.expiresAt),
]);

export const rateLimitBuckets = pgTable("rate_limit_buckets", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("rate_limit_buckets_reset_at_idx").on(table.resetAt)]);

export const webhookEvents = pgTable("webhook_events", {
  eventId: varchar("event_id", { length: 160 }).primaryKey(),
  eventType: varchar("event_type", { length: 120 }).notNull(),
  payload: jsonb("payload"),
  status: varchar("status", { length: 30 }).default("received").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index("webhook_events_created_at_idx").on(table.createdAt)]);

export const refunds = pgTable("refunds", {
  id: uuid("id").defaultRandom().primaryKey(),
  paymentId: uuid("payment_id").notNull().references(() => payments.id, { onDelete: "restrict" }),
  returnId: uuid("return_id").references(() => returns.id, { onDelete: "set null" }),
  razorpayRefundId: varchar("razorpay_refund_id", { length: 120 }),
  amount: integer("amount").notNull(),
  status: varchar("status", { length: 30 }).default("pending").notNull(),
  reason: text("reason").notNull(),
  speed: varchar("speed", { length: 20 }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  ...timestamps,
}, (table) => [
  uniqueIndex("refunds_razorpay_id_idx").on(table.razorpayRefundId).where(sql`${table.razorpayRefundId} IS NOT NULL`),
  uniqueIndex("refunds_return_unique_idx").on(table.returnId).where(sql`${table.returnId} IS NOT NULL`),
  index("refunds_payment_idx").on(table.paymentId),
]);

export const paymentDiscrepancies = pgTable("payment_discrepancies", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  kind: varchar("kind", { length: 60 }).notNull(),
  details: jsonb("details").notNull(),
  status: varchar("status", { length: 30 }).default("open").notNull(),
  resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index("payment_discrepancies_status_idx").on(table.status),
  index("payment_discrepancies_order_idx").on(table.orderId),
]);

export const paymentAuditLogs = pgTable("payment_audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  action: varchar("action", { length: 80 }).notNull(),
  amount: integer("amount"),
  reason: text("reason"),
  metadata: jsonb("metadata"),
  ...timestamps,
}, (table) => [
  index("payment_audit_logs_payment_idx").on(table.paymentId, table.createdAt),
]);

export const doctors = pgTable("doctors", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }).unique(),
  slug: varchar("slug", { length: 180 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  photoUrl: text("photo_url"),
  qualification: varchar("qualification", { length: 240 }).notNull(),
  specialisation: varchar("specialisation", { length: 160 }).notNull(),
  bookingNotificationEmails: text("booking_notification_emails").array().default([]).notNull(),
  registrationNumber: varchar("registration_number", { length: 120 }).notNull(),
  registrationCouncil: varchar("registration_council", { length: 160 }).notNull(),
  experienceYears: integer("experience_years").default(0).notNull(),
  languages: text("languages").array().default([]).notNull(),
  description: text("description").notNull(),
  isFree: boolean("is_free").default(false).notNull(),
  price: integer("price").default(0).notNull(),
  durationMinutes: integer("duration_minutes").default(15).notNull(),
  bufferMinutes: integer("buffer_minutes").default(0).notNull(),
  minNoticeMinutes: integer("min_notice_minutes").default(60).notNull(),
  advanceBookingDays: integer("advance_booking_days").default(30).notNull(),
  isVisible: boolean("is_visible").default(true).notNull(),
  position: integer("position").default(0).notNull(),
  googleCalendarEmail: varchar("google_calendar_email", { length: 255 }),
  googleCalendarRefreshToken: text("google_calendar_refresh_token"),
  googleCalendarConnectedAt: timestamp("google_calendar_connected_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index("doctors_visible_position_idx").on(table.isVisible, table.position),
  check("doctors_experience_nonnegative", sql`${table.experienceYears} >= 0`),
  check("doctors_price_nonnegative", sql`${table.price} >= 0`),
  check("doctors_duration_range", sql`${table.durationMinutes} BETWEEN 5 AND 180`),
  check("doctors_buffer_range", sql`${table.bufferMinutes} BETWEEN 0 AND 120`),
  check("doctors_notice_nonnegative", sql`${table.minNoticeMinutes} >= 0`),
  check("doctors_advance_positive", sql`${table.advanceBookingDays} BETWEEN 1 AND 365`),
]);

export const doctorWeeklyAvailability = pgTable("doctor_weekly_availability", {
  id: uuid("id").defaultRandom().primaryKey(),
  doctorId: uuid("doctor_id").notNull().references(() => doctors.id, { onDelete: "cascade" }),
  weekday: integer("weekday").notNull(),
  startsAt: varchar("starts_at", { length: 5 }).notNull(),
  endsAt: varchar("ends_at", { length: 5 }).notNull(),
  breakStartsAt: varchar("break_starts_at", { length: 5 }),
  breakEndsAt: varchar("break_ends_at", { length: 5 }),
  ...timestamps,
}, (table) => [
  index("doctor_weekly_availability_doctor_day_idx").on(table.doctorId, table.weekday),
  uniqueIndex("doctor_weekly_availability_start_idx").on(table.doctorId, table.weekday, table.startsAt),
  check("doctor_weekly_availability_weekday_range", sql`${table.weekday} BETWEEN 0 AND 6`),
]);

export const doctorTimeOff = pgTable("doctor_time_off", {
  id: uuid("id").defaultRandom().primaryKey(),
  doctorId: uuid("doctor_id").notNull().references(() => doctors.id, { onDelete: "cascade" }),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  ...timestamps,
}, (table) => [
  index("doctor_time_off_doctor_range_idx").on(table.doctorId, table.startsAt, table.endsAt),
  check("doctor_time_off_positive_range", sql`${table.endsAt} > ${table.startsAt}`),
]);

export const consultationBookings = pgTable("consultation_bookings", {
  id: uuid("id").defaultRandom().primaryKey(),
  doctorId: uuid("doctor_id").notNull().references(() => doctors.id, { onDelete: "restrict" }),
  patientId: uuid("patient_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  patientName: varchar("patient_name", { length: 120 }).notNull(),
  patientEmail: varchar("patient_email", { length: 255 }).notNull(),
  patientPhone: varchar("patient_phone", { length: 30 }).notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  price: integer("price").notNull(),
  status: varchar("status", { length: 24 }).default("confirmed").notNull(),
  paymentStatus: varchar("payment_status", { length: 24 }).default("not_required").notNull(),
  holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
  patientReason: text("patient_reason").notNull(),
  doctorNotes: text("doctor_notes"),
  meetingUrl: text("meeting_url"),
  consentAt: timestamp("consent_at", { withTimezone: true }).notNull(),
  canceledAt: timestamp("canceled_at", { withTimezone: true }),
  reminder24SentAt: timestamp("reminder_24_sent_at", { withTimezone: true }),
  reminder1SentAt: timestamp("reminder_1_sent_at", { withTimezone: true }),
  googleCalendarEventId: varchar("google_calendar_event_id", { length: 255 }),
  calendarSyncPending: boolean("calendar_sync_pending").default(false).notNull(),
  calendarSyncStartedAt: timestamp("calendar_sync_started_at", { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index("consultation_bookings_patient_start_idx").on(table.patientId, table.startsAt),
  index("consultation_bookings_doctor_start_idx").on(table.doctorId, table.startsAt),
  index("consultation_bookings_status_hold_idx").on(table.status, table.holdExpiresAt),
  check("consultation_bookings_positive_range", sql`${table.endsAt} > ${table.startsAt}`),
  check("consultation_bookings_price_nonnegative", sql`${table.price} >= 0`),
]);

export const consultationPayments = pgTable("consultation_payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  bookingId: uuid("booking_id").notNull().references(() => consultationBookings.id, { onDelete: "restrict" }).unique(),
  providerOrderId: varchar("provider_order_id", { length: 120 }).unique(),
  providerPaymentId: varchar("provider_payment_id", { length: 120 }).unique(),
  amount: integer("amount").notNull(),
  status: varchar("status", { length: 24 }).default("created").notNull(),
  refundedAmount: integer("refunded_amount").default(0).notNull(),
  ...timestamps,
}, (table) => [
  index("consultation_payments_status_created_idx").on(table.status, table.createdAt),
  check("consultation_payments_amount_positive", sql`${table.amount} > 0`),
  check("consultation_payments_refund_range", sql`${table.refundedAmount} BETWEEN 0 AND ${table.amount}`),
]);

export const consultationRefunds = pgTable("consultation_refunds", {
  id: uuid("id").defaultRandom().primaryKey(),
  paymentId: uuid("payment_id").notNull().references(() => consultationPayments.id, { onDelete: "restrict" }),
  bookingId: uuid("booking_id").notNull().references(() => consultationBookings.id, { onDelete: "restrict" }),
  providerRefundId: varchar("provider_refund_id", { length: 120 }).unique(),
  providerPaymentId: varchar("provider_payment_id", { length: 120 }),
  amount: integer("amount").notNull(),
  status: varchar("status", { length: 24 }).default("pending").notNull(),
  reason: varchar("reason", { length: 500 }).notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  ...timestamps,
}, (table) => [
  index("consultation_refunds_payment_idx").on(table.paymentId),
  index("consultation_refunds_booking_idx").on(table.bookingId),
  check("consultation_refunds_amount_positive", sql`${table.amount} > 0`),
]);

export const consultationAuditLogs = pgTable("consultation_audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  bookingId: uuid("booking_id").references(() => consultationBookings.id, { onDelete: "set null" }),
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  action: varchar("action", { length: 80 }).notNull(),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("consultation_audit_booking_created_idx").on(table.bookingId, table.createdAt),
  index("consultation_audit_actor_created_idx").on(table.actorUserId, table.createdAt),
]);

export const newsletterSubscribers = pgTable("newsletter_subscribers", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  ...timestamps,
});
