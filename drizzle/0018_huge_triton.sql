ALTER TABLE "reviews" ALTER COLUMN "is_approved" SET DEFAULT true;
--> statement-breakpoint
UPDATE "reviews" SET "is_approved" = true WHERE "is_approved" = false;