export type CouponKind = "influencer" | "personal";
export type CouponDiscountType = "percentage" | "fixed";
export type CouponStatus = "scheduled" | "active" | "paused" | "expired" | "used_up";

export type CouponRule = {
  code: string;
  kind: CouponKind;
  type: CouponDiscountType;
  value: number;
  maxDiscount: number | null;
  startsAt: Date;
  expiresAt: Date;
  minOrder: number;
  maxUses: number | null;
  maxUsesPerCustomer: number | null;
  isActive: boolean;
  archivedAt: Date | null;
};

export type CouponCartLine = {
  id: string;
  productId: string;
  categoryId: string;
  unitPrice: number;
  quantity: number;
};

export type CouponScope = { categoryId: string | null; productId: string | null };
export type CouponAssignment = { email: string; userId: string | null } | null;
export type CouponCustomer = { id: string; email: string };
export type CouponUseCounts = { total: number; customer: number };

export function normalizeCouponCode(code: string) {
  return code.trim().toUpperCase();
}

export function normalizeCouponEmail(email: string) {
  return email.trim().toLowerCase();
}

export function generateCouponCode(randomBytes: Uint8Array) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from(randomBytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

export function parseIstDateTime(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error("Enter a valid India Standard Time date and time.");
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const parts = [yearText, monthText, dayText, hourText, minuteText].map(Number);
  const [year, month, day, hour, minute] = parts;
  if (year < 1970 || year > 9999) throw new Error("Enter a valid India Standard Time date and time.");
  const utcWallTime = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(utcWallTime);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day || hour > 23 || minute > 59) {
    throw new Error("Enter a valid India Standard Time date and time.");
  }
  return new Date(utcWallTime - 330 * 60_000);
}

export function formatIstDateTime(value: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export function getCouponStatus(
  coupon: CouponRule,
  usage: CouponUseCounts,
  now = new Date(),
): CouponStatus {
  if (coupon.expiresAt <= now) return "expired";
  if (coupon.maxUses !== null && usage.total >= coupon.maxUses) return "used_up";
  if (!coupon.isActive) return "paused";
  if (coupon.startsAt > now) return "scheduled";
  return "active";
}

export function allocateDiscount(lines: { id: string; eligibleSubtotal: number }[], discount: number) {
  const eligibleSubtotal = lines.reduce((sum, line) => sum + line.eligibleSubtotal, 0);
  if (discount <= 0 || eligibleSubtotal <= 0) return lines.map((line) => ({ ...line, couponDiscount: 0 }));

  const allocations = lines.map((line) => {
    const numerator = discount * line.eligibleSubtotal;
    return { ...line, couponDiscount: Math.floor(numerator / eligibleSubtotal), remainder: numerator % eligibleSubtotal };
  });
  let remaining = discount - allocations.reduce((sum, line) => sum + line.couponDiscount, 0);
  const byRemainder = [...allocations].sort((a, b) => b.remainder - a.remainder || a.id.localeCompare(b.id));
  for (const line of byRemainder) {
    if (remaining === 0) break;
    if (line.eligibleSubtotal > line.couponDiscount) {
      const target = allocations.find((item) => item.id === line.id);
      if (target) target.couponDiscount += 1;
      remaining -= 1;
    }
  }
  return allocations.map(({ id, eligibleSubtotal, couponDiscount }) => ({ id, eligibleSubtotal, couponDiscount }));
}

export function allocateReturnedCouponDiscount(input: {
  lineQuantity: number;
  lineDiscount: number;
  alreadyReturnedQuantity: number;
  alreadyAllocatedDiscount: number;
  returnQuantity: number;
}) {
  const remainingQuantity = input.lineQuantity - input.alreadyReturnedQuantity;
  if (!Number.isInteger(remainingQuantity) || input.returnQuantity < 1 || input.returnQuantity > remainingQuantity) {
    throw new Error("Return quantity is outside the unreturned item quantity.");
  }
  const remainingDiscount = Math.max(0, input.lineDiscount - input.alreadyAllocatedDiscount);
  return input.returnQuantity === remainingQuantity
    ? remainingDiscount
    : Math.round(remainingDiscount * input.returnQuantity / remainingQuantity);
}

export function validateCouponUse(input: {
  coupon: CouponRule | null;
  assignment: CouponAssignment;
  customer: CouponCustomer;
  scopes: CouponScope[];
  appliesToAll: boolean;
  cart: CouponCartLine[];
  usage: CouponUseCounts;
  now?: Date;
}) {
  const { coupon, assignment, customer, scopes, appliesToAll, cart, usage } = input;
  const now = input.now ?? new Date();
  if (!coupon) return { error: "That coupon code was not found." } as const;
  if (!assignment) return { error: "This coupon is not available yet." } as const;
  if (coupon.kind === "personal" && assignment.userId === null) return { error: "This personal coupon is not available yet." } as const;
  if (coupon.kind === "personal" &&
      (assignment.userId !== customer.id || normalizeCouponEmail(assignment.email) !== normalizeCouponEmail(customer.email))) {
    return { error: "This personal coupon is assigned to a different account." } as const;
  }
  if (coupon.archivedAt) return { error: "This coupon is no longer available." } as const;
  if (!coupon.isActive) return { error: "This coupon is paused." } as const;
  if (coupon.startsAt > now) return { error: "This coupon is not valid yet." } as const;
  if (coupon.expiresAt <= now) return { error: "This coupon has expired." } as const;
  if (coupon.maxUses !== null && usage.total >= coupon.maxUses) return { error: "This coupon has reached its usage limit." } as const;
  if (coupon.maxUsesPerCustomer !== null && usage.customer >= coupon.maxUsesPerCustomer) {
    return { error: "You have already used this coupon the maximum number of times." } as const;
  }

  const eligible = cart.filter((line) => appliesToAll || scopes.some((scope) =>
    (scope.productId !== null && scope.productId === line.productId) ||
    (scope.categoryId !== null && scope.categoryId === line.categoryId)));
  if (!eligible.length) return { error: "This coupon does not apply to the products in your bag." } as const;
  const eligibleSubtotal = eligible.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  if (eligibleSubtotal < coupon.minOrder) {
    return { error: `Add at least ₹${(coupon.minOrder / 100).toFixed(2)} in eligible products to use this coupon.` } as const;
  }
  const rawDiscount = coupon.type === "percentage"
    ? Math.round(eligibleSubtotal * coupon.value / 100)
    : Math.min(eligibleSubtotal, coupon.value);
  const discount = Math.min(rawDiscount, coupon.maxDiscount ?? rawDiscount, eligibleSubtotal);
  const lines = allocateDiscount(eligible.map((line) => ({
    id: line.id,
    eligibleSubtotal: line.unitPrice * line.quantity,
  })), discount);
  return { coupon, eligibleSubtotal, discount, lines } as const;
}

export function couponDateRangeUtc(fromIst: string, toIst: string) {
  const from = parseIstDateTime(fromIst);
  const to = parseIstDateTime(toIst);
  if (to <= from) throw new Error("The end date and time must be after the start.");
  return { from, to };
}
