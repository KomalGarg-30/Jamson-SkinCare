ALTER TYPE "public"."user_role" ADD VALUE 'doctor';--> statement-breakpoint
CREATE TABLE "consultation_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid,
	"actor_user_id" uuid,
	"action" varchar(80) NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consultation_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doctor_id" uuid NOT NULL,
	"patient_id" uuid NOT NULL,
	"patient_name" varchar(120) NOT NULL,
	"patient_email" varchar(255) NOT NULL,
	"patient_phone" varchar(30) NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"price" integer NOT NULL,
	"status" varchar(24) DEFAULT 'confirmed' NOT NULL,
	"payment_status" varchar(24) DEFAULT 'not_required' NOT NULL,
	"hold_expires_at" timestamp with time zone,
	"patient_reason" text NOT NULL,
	"doctor_notes" text,
	"meeting_url" text,
	"consent_at" timestamp with time zone NOT NULL,
	"canceled_at" timestamp with time zone,
	"reminder_24_sent_at" timestamp with time zone,
	"reminder_1_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consultation_bookings_positive_range" CHECK ("consultation_bookings"."ends_at" > "consultation_bookings"."starts_at"),
	CONSTRAINT "consultation_bookings_price_nonnegative" CHECK ("consultation_bookings"."price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "consultation_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"provider_order_id" varchar(120),
	"provider_payment_id" varchar(120),
	"amount" integer NOT NULL,
	"status" varchar(24) DEFAULT 'created' NOT NULL,
	"refunded_amount" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consultation_payments_booking_id_unique" UNIQUE("booking_id"),
	CONSTRAINT "consultation_payments_provider_order_id_unique" UNIQUE("provider_order_id"),
	CONSTRAINT "consultation_payments_provider_payment_id_unique" UNIQUE("provider_payment_id"),
	CONSTRAINT "consultation_payments_amount_positive" CHECK ("consultation_payments"."amount" > 0),
	CONSTRAINT "consultation_payments_refund_range" CHECK ("consultation_payments"."refunded_amount" BETWEEN 0 AND "consultation_payments"."amount")
);
--> statement-breakpoint
CREATE TABLE "consultation_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"provider_refund_id" varchar(120),
	"amount" integer NOT NULL,
	"status" varchar(24) DEFAULT 'pending' NOT NULL,
	"reason" varchar(500) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consultation_refunds_provider_refund_id_unique" UNIQUE("provider_refund_id"),
	CONSTRAINT "consultation_refunds_amount_positive" CHECK ("consultation_refunds"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "doctor_time_off" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doctor_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_time_off_positive_range" CHECK ("doctor_time_off"."ends_at" > "doctor_time_off"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "doctor_weekly_availability" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doctor_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"starts_at" varchar(5) NOT NULL,
	"ends_at" varchar(5) NOT NULL,
	"break_starts_at" varchar(5),
	"break_ends_at" varchar(5),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctor_weekly_availability_weekday_range" CHECK ("doctor_weekly_availability"."weekday" BETWEEN 0 AND 6)
);
--> statement-breakpoint
CREATE TABLE "doctors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"slug" varchar(180) NOT NULL,
	"name" varchar(120) NOT NULL,
	"photo_url" text,
	"qualification" varchar(240) NOT NULL,
	"specialisation" varchar(160) NOT NULL,
	"registration_number" varchar(120) NOT NULL,
	"registration_council" varchar(160) NOT NULL,
	"experience_years" integer DEFAULT 0 NOT NULL,
	"languages" text[] DEFAULT '{}' NOT NULL,
	"description" text NOT NULL,
	"is_free" boolean DEFAULT false NOT NULL,
	"price" integer DEFAULT 0 NOT NULL,
	"duration_minutes" integer DEFAULT 15 NOT NULL,
	"buffer_minutes" integer DEFAULT 0 NOT NULL,
	"min_notice_minutes" integer DEFAULT 60 NOT NULL,
	"advance_booking_days" integer DEFAULT 30 NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctors_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "doctors_slug_unique" UNIQUE("slug"),
	CONSTRAINT "doctors_experience_nonnegative" CHECK ("doctors"."experience_years" >= 0),
	CONSTRAINT "doctors_price_nonnegative" CHECK ("doctors"."price" >= 0),
	CONSTRAINT "doctors_duration_range" CHECK ("doctors"."duration_minutes" BETWEEN 5 AND 180),
	CONSTRAINT "doctors_buffer_range" CHECK ("doctors"."buffer_minutes" BETWEEN 0 AND 120),
	CONSTRAINT "doctors_notice_nonnegative" CHECK ("doctors"."min_notice_minutes" >= 0),
	CONSTRAINT "doctors_advance_positive" CHECK ("doctors"."advance_booking_days" BETWEEN 1 AND 365)
);
--> statement-breakpoint
ALTER TABLE "consultation_audit_logs" ADD CONSTRAINT "consultation_audit_logs_booking_id_consultation_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."consultation_bookings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_audit_logs" ADD CONSTRAINT "consultation_audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_bookings" ADD CONSTRAINT "consultation_bookings_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_bookings" ADD CONSTRAINT "consultation_bookings_patient_id_users_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_payments" ADD CONSTRAINT "consultation_payments_booking_id_consultation_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."consultation_bookings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_refunds" ADD CONSTRAINT "consultation_refunds_payment_id_consultation_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."consultation_payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_refunds" ADD CONSTRAINT "consultation_refunds_booking_id_consultation_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."consultation_bookings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultation_refunds" ADD CONSTRAINT "consultation_refunds_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doctor_time_off" ADD CONSTRAINT "doctor_time_off_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doctor_weekly_availability" ADD CONSTRAINT "doctor_weekly_availability_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "doctors" ADD CONSTRAINT "doctors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consultation_audit_booking_created_idx" ON "consultation_audit_logs" USING btree ("booking_id","created_at");--> statement-breakpoint
CREATE INDEX "consultation_audit_actor_created_idx" ON "consultation_audit_logs" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "consultation_bookings_patient_start_idx" ON "consultation_bookings" USING btree ("patient_id","starts_at");--> statement-breakpoint
CREATE INDEX "consultation_bookings_doctor_start_idx" ON "consultation_bookings" USING btree ("doctor_id","starts_at");--> statement-breakpoint
CREATE INDEX "consultation_bookings_status_hold_idx" ON "consultation_bookings" USING btree ("status","hold_expires_at");--> statement-breakpoint
CREATE INDEX "consultation_payments_status_created_idx" ON "consultation_payments" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "consultation_refunds_payment_idx" ON "consultation_refunds" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "consultation_refunds_booking_idx" ON "consultation_refunds" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "doctor_time_off_doctor_range_idx" ON "doctor_time_off" USING btree ("doctor_id","starts_at","ends_at");--> statement-breakpoint
CREATE INDEX "doctor_weekly_availability_doctor_day_idx" ON "doctor_weekly_availability" USING btree ("doctor_id","weekday");--> statement-breakpoint
CREATE UNIQUE INDEX "doctor_weekly_availability_start_idx" ON "doctor_weekly_availability" USING btree ("doctor_id","weekday","starts_at");--> statement-breakpoint
CREATE INDEX "doctors_visible_position_idx" ON "doctors" USING btree ("is_visible","position");