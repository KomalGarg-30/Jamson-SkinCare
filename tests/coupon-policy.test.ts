import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateDiscount,
  allocateReturnedCouponDiscount,
  couponDateRangeUtc,
  formatIstDateTime,
  generateCouponCode,
  getCouponStatus,
  normalizeCouponCode,
  normalizeCouponEmail,
  parseIstDateTime,
  validateCouponUse,
  type CouponRule,
} from "../lib/coupon-policy";

const now = new Date("2026-03-01T06:30:00.000Z");
const coupon: CouponRule = {
  code: "SAVE10",
  kind: "influencer",
  type: "percentage",
  value: 10,
  maxDiscount: 5000,
  startsAt: new Date("2026-03-01T00:00:00.000Z"),
  expiresAt: new Date("2026-04-01T00:00:00.000Z"),
  minOrder: 10000,
  maxUses: 10,
  maxUsesPerCustomer: 2,
  isActive: true,
  archivedAt: null,
};

test("normalizes coupon codes and owner emails", () => {
  assert.equal(normalizeCouponCode("  save10 "), "SAVE10");
  assert.equal(normalizeCouponEmail("  Person@Example.com "), "person@example.com");
  assert.equal(generateCouponCode(new Uint8Array([0, 1, 2, 31])).length, 4);
});

test("converts India-local coupon validity boundaries to and from UTC", () => {
  const parsed = parseIstDateTime("2026-03-01T12:00");
  assert.equal(parsed.toISOString(), "2026-03-01T06:30:00.000Z");
  assert.equal(formatIstDateTime(parsed), "2026-03-01T12:00");
  assert.throws(() => parseIstDateTime("2026-02-30T12:00"));
  assert.throws(() => couponDateRangeUtc("2026-03-02T10:00", "2026-03-02T09:00"));
});

test("coupon statuses respect the start, expiry, pause, and usage boundaries", () => {
  assert.equal(getCouponStatus({ ...coupon, startsAt: new Date("2026-03-02T00:00:00Z") }, { total: 0, customer: 0 }, now), "scheduled");
  assert.equal(getCouponStatus(coupon, { total: 10, customer: 0 }, now), "used_up");
  assert.equal(getCouponStatus({ ...coupon, isActive: false }, { total: 0, customer: 0 }, now), "paused");
  assert.equal(getCouponStatus({ ...coupon, expiresAt: now }, { total: 0, customer: 0 }, now), "expired");
});

test("coupon use applies category and product scopes and caps discounts", () => {
  const result = validateCouponUse({
    coupon,
    assignment: { email: "owner@example.com", userId: null },
    customer: { id: "customer-1", email: "customer@example.com" },
    appliesToAll: false,
    scopes: [{ categoryId: "skin", productId: null }],
    cart: [
      { id: "line-1", productId: "p1", categoryId: "skin", unitPrice: 40_000, quantity: 1 },
      { id: "line-2", productId: "p2", categoryId: "hair", unitPrice: 30_000, quantity: 1 },
    ],
    usage: { total: 0, customer: 0 },
    now,
  });
  if ("error" in result) assert.fail(result.error);
  assert.equal(result.discount, 4_000);
  assert.equal(result.eligibleSubtotal, 40_000);
  assert.equal(result.lines[0].couponDiscount, 4_000);
});

test("personal coupons require the verified assigned account and per-customer limit", () => {
  const personal = { ...coupon, kind: "personal" as const };
  const input = {
    coupon: personal,
    assignment: { email: "owner@example.com", userId: "owner-1" },
    customer: { id: "other-1", email: "owner@example.com" },
    appliesToAll: true,
    scopes: [],
    cart: [{ id: "line-1", productId: "p1", categoryId: "skin", unitPrice: 20_000, quantity: 1 }],
    usage: { total: 0, customer: 0 },
    now,
  };
  const wrongAccount = validateCouponUse(input);
  assert.equal("error" in wrongAccount ? wrongAccount.error : null, "This personal coupon is assigned to a different account.");
  const overLimit = validateCouponUse({ ...input, customer: { id: "owner-1", email: "OWNER@example.com" }, usage: { total: 1, customer: 2 } });
  assert.equal("error" in overLimit ? overLimit.error : null, "You have already used this coupon the maximum number of times.");
});

test("coupon failures explain assignment, validity, archive, and usage limits", () => {
  const input = {
    coupon,
    assignment: { email: "owner@example.com", userId: null },
    customer: { id: "customer-1", email: "customer@example.com" },
    appliesToAll: true,
    scopes: [],
    cart: [{ id: "line-1", productId: "p1", categoryId: "skin", unitPrice: 20_000, quantity: 1 }],
    usage: { total: 0, customer: 0 },
    now,
  };
  const cases = [
    [{ ...input, coupon: null }, "That coupon code was not found."],
    [{ ...input, assignment: null }, "This coupon is not available yet."],
    [{ ...input, coupon: { ...coupon, isActive: false } }, "This coupon is paused."],
    [{ ...input, coupon: { ...coupon, startsAt: new Date("2026-03-02T00:00:00Z") } }, "This coupon is not valid yet."],
    [{ ...input, coupon: { ...coupon, expiresAt: now } }, "This coupon has expired."],
    [{ ...input, coupon: { ...coupon, archivedAt: now } }, "This coupon is no longer available."],
    [{ ...input, usage: { total: 10, customer: 0 } }, "This coupon has reached its usage limit."],
    [{ ...input, usage: { total: 0, customer: 2 } }, "You have already used this coupon the maximum number of times."],
  ] as const;
  for (const [candidate, expected] of cases) {
    const result = validateCouponUse(candidate);
    assert.equal("error" in result ? result.error : null, expected);
  }
});

test("flat discounts are limited to eligible subtotal and minimum spend uses eligible items", () => {
  const fixed = { ...coupon, type: "fixed" as const, value: 30_000, maxDiscount: null, minOrder: 25_000 };
  const input = {
    coupon: fixed,
    assignment: { email: "owner@example.com", userId: null },
    customer: { id: "customer-1", email: "customer@example.com" },
    appliesToAll: false,
    scopes: [{ categoryId: null, productId: "eligible" }],
    cart: [
      { id: "line-1", productId: "eligible", categoryId: "skin", unitPrice: 20_000, quantity: 1 },
      { id: "line-2", productId: "other", categoryId: "skin", unitPrice: 50_000, quantity: 1 },
    ],
    usage: { total: 0, customer: 0 },
    now,
  };
  const belowMinimum = validateCouponUse(input);
  assert.equal("error" in belowMinimum ? belowMinimum.error : null,
    "Add at least ₹250.00 in eligible products to use this coupon.");

  const result = validateCouponUse({
    ...input,
    cart: input.cart.map((line) => line.id === "line-1" ? { ...line, unitPrice: 40_000 } : line),
  });
  if ("error" in result) assert.fail(result.error);
  assert.equal(result.eligibleSubtotal, 40_000);
  assert.equal(result.discount, 30_000);
  assert.equal(result.lines[0].couponDiscount, 30_000);
});

test("discount allocation sums exactly to the total without exceeding eligible line values", () => {
  const allocation = allocateDiscount([
    { id: "a", eligibleSubtotal: 100 },
    { id: "b", eligibleSubtotal: 200 },
    { id: "c", eligibleSubtotal: 300 },
  ], 101);
  assert.equal(allocation.reduce((sum, line) => sum + line.couponDiscount, 0), 101);
  assert.ok(allocation.every((line) => line.couponDiscount <= line.eligibleSubtotal));
});

test("partial returns distribute the line coupon discount without losing cents", () => {
  const first = allocateReturnedCouponDiscount({
    lineQuantity: 3, lineDiscount: 101, alreadyReturnedQuantity: 0, alreadyAllocatedDiscount: 0, returnQuantity: 1,
  });
  const second = allocateReturnedCouponDiscount({
    lineQuantity: 3, lineDiscount: 101, alreadyReturnedQuantity: 1, alreadyAllocatedDiscount: first, returnQuantity: 1,
  });
  const last = allocateReturnedCouponDiscount({
    lineQuantity: 3, lineDiscount: 101, alreadyReturnedQuantity: 2, alreadyAllocatedDiscount: first + second, returnQuantity: 1,
  });
  assert.equal(first + second + last, 101);
  assert.throws(() => allocateReturnedCouponDiscount({
    lineQuantity: 1, lineDiscount: 0, alreadyReturnedQuantity: 1, alreadyAllocatedDiscount: 0, returnQuantity: 1,
  }));
});
