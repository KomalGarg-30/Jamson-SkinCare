import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type WeeklyAvailability = {
  weekday: number;
  startsAt: string;
  endsAt: string;
  breakStartsAt: string | null;
  breakEndsAt: string | null;
};

export type TimeRange = { startsAt: Date; endsAt: Date };
export type ConsultationRole = "user" | "doctor" | "admin";

const IST_OFFSET = "+05:30";

function encryptionKey() {
  const secret = process.env.CONSULTATION_ENCRYPTION_KEY?.trim();
  if (!secret || secret.length < 32) {
    throw new Error("CONSULTATION_ENCRYPTION_KEY is required for this feature. Add it to .env and restart the app.");
  }
  return createHash("sha256").update(secret).digest();
}

export function encryptPrivateValue(value: string) {
  const key = encryptionKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptPrivateValue(value: string | null) {
  if (!value) return "";
  const [version, ivText, tagText, encryptedText] = value.split(".");
  if (version !== "v1" || !ivText || !tagText || !encryptedText) throw new Error("Stored consultation information could not be decrypted.");
  const key = encryptionKey();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64url")), decipher.final()]).toString("utf8");
}

export function isValidConsultationDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00${IST_OFFSET}`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function localDateTime(date: string, time: string) {
  if (!isValidConsultationDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error("Choose a valid date and time.");
  }
  return new Date(`${date}T${time}:00${IST_OFFSET}`);
}

function minuteOfDay(value: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new Error("Doctor availability contains an invalid time.");
  return Number(match[1]) * 60 + Number(match[2]);
}

function overlaps(leftStart: number, leftEnd: number, rightStart: number, rightEnd: number) {
  return leftStart < rightEnd && rightStart < leftEnd;
}

export function consultationPriceFromRupees(isFree: boolean, amountRupees: number) {
  if (isFree) return 0;
  const amountPaise = Math.round(amountRupees * 100);
  if (!Number.isFinite(amountRupees) || !Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new Error("Paid consultations need a price above ₹0; choose Free consultation for a free appointment.");
  }
  return amountPaise;
}

export function buildConsultationSlots(input: {
  date: string;
  availability: WeeklyAvailability[];
  durationMinutes: number;
  bufferMinutes: number;
  minNoticeMinutes: number;
  advanceBookingDays: number;
  now?: Date;
  bookings: TimeRange[];
  timeOff: TimeRange[];
}) {
  if (!isValidConsultationDate(input.date)) throw new Error("Choose a valid date.");
  const now = input.now ?? new Date();
  const localNoon = localDateTime(input.date, "12:00");
  const weekday = localNoon.getUTCDay();
  const dateStart = localDateTime(input.date, "00:00").getTime();
  const noticeBoundary = now.getTime() + input.minNoticeMinutes * 60_000;
  const advanceBoundary = now.getTime() + input.advanceBookingDays * 86_400_000;
  const slots: Date[] = [];

  for (const window of input.availability.filter((item) => item.weekday === weekday)) {
    const windowStart = minuteOfDay(window.startsAt);
    const windowEnd = minuteOfDay(window.endsAt);
    const breakStart = window.breakStartsAt ? minuteOfDay(window.breakStartsAt) : null;
    const breakEnd = window.breakEndsAt ? minuteOfDay(window.breakEndsAt) : null;
    const step = input.durationMinutes + input.bufferMinutes;
    if (windowEnd <= windowStart || step <= 0) continue;

    for (let minute = windowStart; minute + input.durationMinutes <= windowEnd; minute += step) {
      const start = dateStart + minute * 60_000;
      const end = start + input.durationMinutes * 60_000;
      const paddedStart = start - input.bufferMinutes * 60_000;
      const paddedEnd = end + input.bufferMinutes * 60_000;
      if (start < noticeBoundary || start > advanceBoundary) continue;
      if (breakStart !== null && breakEnd !== null &&
          overlaps(minute, minute + input.durationMinutes, breakStart, breakEnd)) continue;
      if (input.bookings.some((booking) =>
        overlaps(paddedStart, paddedEnd, booking.startsAt.getTime(), booking.endsAt.getTime()))) continue;
      if (input.timeOff.some((period) =>
        overlaps(start, end, period.startsAt.getTime(), period.endsAt.getTime()))) continue;
      slots.push(new Date(start));
    }
  }
  return slots;
}

export function formatIstDateTime(value: Date) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(value);
}

export function hasConsultationAccess(input: {
  role: ConsultationRole;
  actorId: string;
  patientId: string;
  doctorUserId: string | null;
}) {
  if (input.role === "admin") return true;
  if (input.actorId === input.patientId) return true;
  return input.role === "doctor" && input.actorId === input.doctorUserId;
}

export function consultationSettlementAction(input: {
  bookingStatus: string;
  holdExpiresAt: Date | null;
  hasConflict: boolean;
  now: Date;
}) {
  return input.bookingStatus === "pending_payment" &&
    input.holdExpiresAt !== null &&
    input.holdExpiresAt > input.now &&
    !input.hasConflict ? "confirm" as const : "refund" as const;
}

export function cancellationRefundAmount(input: {
  totalAmount: number;
  alreadyRefunded: number;
  pendingRefunds: number;
  hoursBeforeStart: number;
  cancelBeforeHours: number;
  refundPercent: number;
}) {
  if (input.hoursBeforeStart < input.cancelBeforeHours) return 0;
  const remaining = Math.max(0, input.totalAmount - input.alreadyRefunded - input.pendingRefunds);
  return Math.min(remaining, Math.floor(input.totalAmount * input.refundPercent / 100));
}
