CREATE TYPE "public"."coupon_discount_type" AS ENUM('percentage', 'fixed');--> statement-breakpoint
CREATE TYPE "public"."coupon_kind" AS ENUM('influencer', 'personal');--> statement-breakpoint
CREATE TYPE "public"."coupon_redemption_status" AS ENUM('reserved', 'redeemed', 'released');--> statement-breakpoint
CREATE TABLE "coupon_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid NOT NULL,
	"email" varchar(255) NOT NULL,
	"user_id" uuid,
	"assigned_by" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "coupon_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid,
	"coupon_code" varchar(50),
	"event_type" varchar(40) NOT NULL,
	"actor_type" varchar(20) DEFAULT 'system' NOT NULL,
	"actor_user_id" uuid,
	"actor_email" varchar(255),
	"target_user_id" uuid,
	"order_id" uuid,
	"attempted_code" varchar(50),
	"reason" text,
	"old_value" jsonb,
	"new_value" jsonb,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "coupon_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"code" varchar(50) NOT NULL,
	"owner_user_id" uuid,
	"owner_email" varchar(255),
	"eligible_subtotal" integer NOT NULL,
	"discount_amount" integer NOT NULL,
	"status" "coupon_redemption_status" DEFAULT 'reserved' NOT NULL,
	"redeemed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_redemptions_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "coupon_redemptions_amounts_nonnegative" CHECK ("coupon_redemptions"."eligible_subtotal" >= 0 AND "coupon_redemptions"."discount_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "coupon_scopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid NOT NULL,
	"category_id" uuid,
	"product_id" uuid,
	CONSTRAINT "coupon_scopes_one_target_check" CHECK (("coupon_scopes"."category_id" IS NULL) <> ("coupon_scopes"."product_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "coupons" DROP CONSTRAINT "coupons_code_unique";--> statement-breakpoint
ALTER TABLE "coupons" DROP CONSTRAINT "coupons_type_valid";--> statement-breakpoint
ALTER TABLE "coupons" DROP CONSTRAINT "coupons_usage_nonnegative";--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_discount_price_valid";--> statement-breakpoint
UPDATE "coupons" SET "type" = CASE WHEN lower("type") = 'percentage' THEN 'percentage' ELSE 'fixed' END;--> statement-breakpoint
ALTER TABLE "coupons" ALTER COLUMN "type" SET DATA TYPE "public"."coupon_discount_type" USING "type"::"public"."coupon_discount_type";--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "kind" "coupon_kind" DEFAULT 'influencer' NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "max_discount" integer;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "starts_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "applies_to_all" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "max_uses_per_customer" integer;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "expired_at_logged_at" timestamp with time zone;--> statement-breakpoint
UPDATE "coupons" SET "starts_at" = "created_at";--> statement-breakpoint
UPDATE "coupons" SET
	"expires_at" = CASE
		WHEN "expires_at" IS NULL OR "expires_at" <= "starts_at" THEN "starts_at" + interval '1 minute'
		ELSE "expires_at"
	END,
	"is_active" = false;--> statement-breakpoint
ALTER TABLE "coupons" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
WITH normalized AS (
	SELECT
		"id",
		regexp_replace(upper(btrim("code")), '[^A-Z0-9_-]', '', 'g') AS normalized_code,
		count(*) OVER (PARTITION BY regexp_replace(upper(btrim("code")), '[^A-Z0-9_-]', '', 'g')) AS duplicate_count
	FROM "coupons"
)
UPDATE "coupons" AS coupon
SET "code" = CASE
	WHEN normalized.normalized_code = '' OR normalized.duplicate_count > 1
		THEN 'LEGACY-' || substr(replace(normalized."id"::text, '-', ''), 1, 16)
	ELSE normalized.normalized_code
END
FROM normalized
WHERE normalized."id" = coupon."id";--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "coupon_discount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "coupon_eligible_subtotal" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "coupon_id" uuid;--> statement-breakpoint
ALTER TABLE "return_items" ADD COLUMN "coupon_discount_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "products" SET "price" = "discount_price", "updated_at" = now() WHERE "discount_price" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "coupon_assignments" ADD CONSTRAINT "coupon_assignments_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_assignments" ADD CONSTRAINT "coupon_assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_assignments" ADD CONSTRAINT "coupon_assignments_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_events" ADD CONSTRAINT "coupon_events_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_events" ADD CONSTRAINT "coupon_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_events" ADD CONSTRAINT "coupon_events_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_events" ADD CONSTRAINT "coupon_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_scopes" ADD CONSTRAINT "coupon_scopes_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_scopes" ADD CONSTRAINT "coupon_scopes_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_scopes" ADD CONSTRAINT "coupon_scopes_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_assignments_current_coupon_idx" ON "coupon_assignments" USING btree ("coupon_id") WHERE "coupon_assignments"."removed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "coupon_assignments_user_idx" ON "coupon_assignments" USING btree ("user_id","removed_at");--> statement-breakpoint
CREATE INDEX "coupon_assignments_email_idx" ON "coupon_assignments" USING btree ("email","removed_at");--> statement-breakpoint
CREATE INDEX "coupon_events_coupon_created_idx" ON "coupon_events" USING btree ("coupon_id","created_at");--> statement-breakpoint
CREATE INDEX "coupon_events_actor_created_idx" ON "coupon_events" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "coupon_events_order_idx" ON "coupon_events" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_coupon_status_idx" ON "coupon_redemptions" USING btree ("coupon_id","status");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_user_status_idx" ON "coupon_redemptions" USING btree ("coupon_id","user_id","status");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_owner_idx" ON "coupon_redemptions" USING btree ("owner_user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_scopes_category_unique_idx" ON "coupon_scopes" USING btree ("coupon_id","category_id") WHERE "coupon_scopes"."category_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_scopes_product_unique_idx" ON "coupon_scopes" USING btree ("coupon_id","product_id") WHERE "coupon_scopes"."product_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
WITH matched_orders AS (
	SELECT
		order_row."id" AS order_id,
		min(coupon_row."id"::text)::uuid AS coupon_id,
		count(coupon_row."id") AS match_count
	FROM "orders" AS order_row
	INNER JOIN "coupons" AS coupon_row
		ON regexp_replace(upper(btrim(order_row."coupon_code")), '[^A-Z0-9_-]', '', 'g') = coupon_row."code"
	WHERE order_row."coupon_code" IS NOT NULL
	GROUP BY order_row."id"
)
UPDATE "orders" AS order_row
SET "coupon_id" = matched_orders.coupon_id
FROM matched_orders
WHERE matched_orders.order_id = order_row."id"
	AND matched_orders.match_count = 1;--> statement-breakpoint
INSERT INTO "coupon_redemptions" (
	"coupon_id", "order_id", "user_id", "code", "owner_user_id", "owner_email",
	"eligible_subtotal", "discount_amount", "status", "redeemed_at", "released_at",
	"created_at", "updated_at"
)
SELECT
	order_row."coupon_id",
	order_row."id",
	order_row."user_id",
	coupon_row."code",
	NULL,
	NULL,
	COALESCE((SELECT sum(item."unit_price" * item."quantity")::int FROM "order_items" AS item WHERE item."order_id" = order_row."id"), order_row."subtotal"),
	order_row."discount",
	CASE
		WHEN order_row."payment_status" IN ('paid', 'captured', 'collected', 'refunded')
			OR (order_row."payment_method" = 'cod' AND order_row."status" IN ('confirmed', 'shipped', 'delivered'))
			THEN 'redeemed'::"coupon_redemption_status"
		WHEN order_row."status" = 'cancelled' OR order_row."payment_status" IN ('failed', 'expired')
			THEN 'released'::"coupon_redemption_status"
		ELSE 'reserved'::"coupon_redemption_status"
	END,
	CASE
		WHEN order_row."payment_status" IN ('paid', 'captured', 'collected', 'refunded')
			OR (order_row."payment_method" = 'cod' AND order_row."status" IN ('confirmed', 'shipped', 'delivered'))
			THEN order_row."created_at"
		ELSE NULL
	END,
	CASE
		WHEN order_row."status" = 'cancelled' OR order_row."payment_status" IN ('failed', 'expired')
			THEN order_row."created_at"
		ELSE NULL
	END,
	order_row."created_at",
	order_row."updated_at"
FROM "orders" AS order_row
INNER JOIN "coupons" AS coupon_row ON coupon_row."id" = order_row."coupon_id"
WHERE order_row."coupon_id" IS NOT NULL
ON CONFLICT ("order_id") DO NOTHING;--> statement-breakpoint
UPDATE "coupons" AS coupon_row
SET "used_count" = GREATEST(
	coupon_row."used_count",
	(SELECT count(*)::int FROM "coupon_redemptions" AS redemption WHERE redemption."coupon_id" = coupon_row."id" AND redemption."status" IN ('reserved', 'redeemed'))
);--> statement-breakpoint
WITH line_raw AS (
	SELECT
		item."id",
		item."order_id",
		(item."unit_price"::bigint * item."quantity") AS eligible_subtotal,
		order_row."discount",
		sum(item."unit_price"::bigint * item."quantity") OVER (PARTITION BY item."order_id") AS total_eligible
	FROM "order_items" AS item
	INNER JOIN "orders" AS order_row ON order_row."id" = item."order_id"
	WHERE order_row."coupon_id" IS NOT NULL
),
line_floors AS (
	SELECT
		*,
		floor("discount"::numeric * "eligible_subtotal" / NULLIF("total_eligible", 0))::int AS base_discount,
		("discount"::numeric * "eligible_subtotal") % NULLIF("total_eligible", 0) AS remainder
	FROM line_raw
),
line_ranked AS (
	SELECT
		*,
		row_number() OVER (PARTITION BY "order_id" ORDER BY remainder DESC, "id") AS remainder_rank,
		("discount" - sum(base_discount) OVER (PARTITION BY "order_id")) AS remaining_discount
	FROM line_floors
)
UPDATE "order_items" AS item
SET
	"coupon_eligible_subtotal" = line_ranked.eligible_subtotal::int,
	"coupon_discount" = line_ranked.base_discount + CASE WHEN line_ranked.remainder_rank <= line_ranked.remaining_discount THEN 1 ELSE 0 END
FROM line_ranked
WHERE line_ranked."id" = item."id";--> statement-breakpoint
INSERT INTO "coupon_events" ("coupon_id", "coupon_code", "event_type", "actor_type", "reason", "new_value", "created_at")
SELECT
	coupon_row."id",
	coupon_row."code",
	'created',
	'system',
	'Legacy coupon migrated; it is paused until an admin assigns an owner and activates it.',
	jsonb_build_object('legacy', true, 'kind', coupon_row."kind", 'type', coupon_row."type", 'value', coupon_row."value", 'usedCount', coupon_row."used_count"),
	coupon_row."created_at"
FROM "coupons" AS coupon_row;--> statement-breakpoint
INSERT INTO "coupon_events" ("coupon_id", "coupon_code", "event_type", "actor_type", "reason")
SELECT coupon_row."id", coupon_row."code", 'paused', 'system', 'Existing coupons were paused during migration pending owner assignment.'
FROM "coupons" AS coupon_row;--> statement-breakpoint
INSERT INTO "coupon_events" ("coupon_id", "coupon_code", "event_type", "actor_type", "target_user_id", "order_id", "reason")
SELECT
	redemption."coupon_id",
	redemption."code",
	CASE redemption."status" WHEN 'redeemed' THEN 'redeemed' WHEN 'released' THEN 'cancelled' ELSE 'applied' END,
	'system',
	redemption."user_id",
	redemption."order_id",
	CASE redemption."status" WHEN 'released' THEN 'Legacy unpaid or cancelled coupon use released.' ELSE NULL END
FROM "coupon_redemptions" AS redemption;--> statement-breakpoint
INSERT INTO "coupon_events" ("coupon_id", "coupon_code", "event_type", "actor_type", "target_user_id", "order_id")
SELECT redemption."coupon_id", redemption."code", 'applied', 'system', redemption."user_id", redemption."order_id"
FROM "coupon_redemptions" AS redemption
WHERE redemption."status" = 'redeemed';--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_code_lower_unique_idx" ON "coupons" USING btree (lower("code"));--> statement-breakpoint
ALTER TABLE "products" DROP COLUMN "discount_price";--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_max_discount_positive" CHECK ("coupons"."max_discount" IS NULL OR "coupons"."max_discount" > 0);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_min_order_nonnegative" CHECK ("coupons"."min_order" >= 0);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_max_uses_positive" CHECK ("coupons"."max_uses" IS NULL OR "coupons"."max_uses" > 0);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_used_count_nonnegative" CHECK ("coupons"."used_count" >= 0);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_customer_limit_positive" CHECK ("coupons"."max_uses_per_customer" IS NULL OR "coupons"."max_uses_per_customer" > 0);--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_validity_order" CHECK ("coupons"."expires_at" > "coupons"."starts_at");--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_coupon_amounts_nonnegative" CHECK ("order_items"."coupon_discount" >= 0 AND "order_items"."coupon_eligible_subtotal" >= 0);--> statement-breakpoint
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_coupon_discount_nonnegative" CHECK ("return_items"."coupon_discount_amount" >= 0);