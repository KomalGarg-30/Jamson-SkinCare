import { z } from "zod";

export const reviewSubmissionSchema = z.object({
  productId: z.uuid(),
  orderId: z.uuid().nullable().optional(),
  rating: z.number().int().min(1).max(5),
  title: z.string().max(160).optional(),
  body: z.string().trim().min(10).max(3000),
});

export function summarizeReviews(ratings: number[]) {
  return {
    reviewCount: ratings.length,
    rating: ratings.length ? Math.round(ratings.reduce((sum, rating) => sum + rating, 0) * 100 / ratings.length) : 0,
  };
}
