import assert from "node:assert/strict";
import test from "node:test";
import { reviewSubmissionSchema, summarizeReviews } from "../lib/reviews";

const baseReview = {
  productId: "00000000-0000-4000-8000-000000000001",
  rating: 5,
  body: "A lovely product that I enjoy using every day.",
};

test("a signed-in customer review does not require a purchase order", () => {
  assert.equal(reviewSubmissionSchema.safeParse(baseReview).success, true);
  assert.equal(reviewSubmissionSchema.safeParse({ ...baseReview, orderId: null }).success, true);
});

test("a review can retain an optional verified purchase association", () => {
  const result = reviewSubmissionSchema.safeParse({
    ...baseReview,
    orderId: "00000000-0000-4000-8000-000000000002",
  });
  assert.equal(result.success, true);
});

test("review summaries include every published review and use the product rating scale", () => {
  assert.deepEqual(summarizeReviews([5, 4, 3]), { reviewCount: 3, rating: 400 });
  assert.deepEqual(summarizeReviews([]), { reviewCount: 0, rating: 0 });
});
