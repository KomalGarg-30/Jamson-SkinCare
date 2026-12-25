ALTER TABLE "consultation_bookings" ADD COLUMN "google_calendar_event_id" varchar(255);--> statement-breakpoint
ALTER TABLE "consultation_bookings" ADD COLUMN "calendar_sync_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "google_calendar_email" varchar(255);--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "google_calendar_refresh_token" text;--> statement-breakpoint
ALTER TABLE "doctors" ADD COLUMN "google_calendar_connected_at" timestamp with time zone;