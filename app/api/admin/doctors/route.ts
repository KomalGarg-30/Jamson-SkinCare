import { and, asc, eq, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { auditLogs, consultationAuditLogs, doctors, doctorTimeOff, doctorWeeklyAvailability, users } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const availabilitySchema = z.array(z.object({
  weekday: z.number().int().min(0).max(6),
  startsAt: time,
  endsAt: time,
  breakStartsAt: time.nullable().optional(),
  breakEndsAt: time.nullable().optional(),
})).max(35).superRefine((entries, context) => {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  for (const [index, item] of entries.entries()) {
    if (minutes(item.endsAt) <= minutes(item.startsAt)) {
      context.addIssue({ code: "custom", path: [index, "endsAt"], message: "Availability must end after it starts." });
    }
    if (Boolean(item.breakStartsAt) !== Boolean(item.breakEndsAt)) {
      context.addIssue({ code: "custom", path: [index, "breakStartsAt"], message: "Set both break times or leave both blank." });
    } else if (item.breakStartsAt && item.breakEndsAt &&
        (minutes(item.breakStartsAt) < minutes(item.startsAt) ||
          minutes(item.breakEndsAt) > minutes(item.endsAt) ||
          minutes(item.breakEndsAt) <= minutes(item.breakStartsAt))) {
      context.addIssue({ code: "custom", path: [index, "breakStartsAt"], message: "Break must fit within availability." });
    }
  }
  for (let index = 0; index < entries.length; index += 1) {
    for (let other = index + 1; other < entries.length; other += 1) {
      if (entries[index].weekday === entries[other].weekday &&
          minutes(entries[index].startsAt) < minutes(entries[other].endsAt) &&
          minutes(entries[other].startsAt) < minutes(entries[index].endsAt)) {
        context.addIssue({ code: "custom", path: [other], message: "Availability windows on the same day cannot overlap." });
      }
    }
  }
});
const profileSchema = z.object({
  id: z.uuid().optional(),
  userId: z.uuid().nullable().optional(),
  slug: z.string().trim().min(2).max(180)
    .refine((value) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value), "Use lowercase letters, numbers, and single hyphens only."),
  name: z.string().trim().min(2).max(120),
  photoUrl: z.string().trim().url().max(2000).nullable().optional(),
  qualification: z.string().trim().min(2).max(240),
  specialisation: z.string().trim().min(2).max(160),
  bookingNotificationEmails: z.array(z.email().transform((email) => email.toLowerCase()))
    .max(10).default([]).transform((emails) => [...new Set(emails)]),
  registrationNumber: z.string().trim().min(2).max(120),
  registrationCouncil: z.string().trim().min(2).max(160),
  experienceYears: z.number().int().min(0).max(80),
  languages: z.array(z.string().trim().min(1).max(60)).max(12),
  description: z.string().trim().min(5).max(5000),
  isFree: z.boolean(),
  price: z.number().int().min(0).max(100_000_000),
  durationMinutes: z.number().int().min(5).max(180).default(15),
  bufferMinutes: z.number().int().min(0).max(120).default(0),
  minNoticeMinutes: z.number().int().min(0).max(525600).default(60),
  advanceBookingDays: z.number().int().min(1).max(365).default(30),
  isVisible: z.boolean().default(true),
  position: z.number().int().min(0).max(100000).default(0),
  availability: availabilitySchema,
}).superRefine((input, context) => {
  if (input.isFree && input.price !== 0) {
    context.addIssue({ code: "custom", path: ["price"], message: "Free consultations must have a price of ₹0." });
  } else if (!input.isFree && input.price <= 0) {
    context.addIssue({ code: "custom", path: ["price"], message: "Paid consultations need a price above ₹0; choose Free consultation for a free appointment." });
  }
});

export async function GET() {
  try {
    await requireAdmin();
    const [rows, accounts, schedules, timeOff] = await Promise.all([
      db.select().from(doctors).orderBy(asc(doctors.position), asc(doctors.name)),
      db.select({ id: users.id, name: users.name, email: users.email }).from(users)
        .where(and(or(eq(users.role, "user"), eq(users.role, "doctor")), eq(users.emailVerified, true), eq(users.isBlocked, false))),
      db.select().from(doctorWeeklyAvailability),
      db.select().from(doctorTimeOff),
    ]);
    return NextResponse.json({ doctors: rows.map((doctor) => ({
      ...doctor, availability: schedules.filter((item) => item.doctorId === doctor.id),
      timeOff: timeOff.filter((item) => item.doctorId === doctor.id),
    })), accounts });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireAdmin();
    const input = profileSchema.parse(await request.json());
    if (input.id) return NextResponse.json({ error: "Use PUT to update a doctor profile." }, { status: 400 });
    const doctorId = await db.transaction(async (tx) => {
      if (input.userId) {
        const [account] = await tx.select({ id: users.id, role: users.role, emailVerified: users.emailVerified })
          .from(users).where(eq(users.id, input.userId)).for("update").limit(1);
        if (!account || !account.emailVerified || (account.role !== "user" && account.role !== "doctor")) {
          throw new Error("Choose an existing verified customer account for doctor login.");
        }
        if (account.role !== "doctor") {
          await tx.update(users).set({ role: "doctor", sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, account.id));
          await tx.insert(auditLogs).values({
            actorUserId: admin.id, targetUserId: account.id, action: "role_changed",
            oldValue: { role: "user" }, newValue: { role: "doctor" },
          });
        }
      }
      const { availability, id, ...values } = input;
      if (id) throw new Error("Use PUT to update a doctor profile.");
      const [doctor] = await tx.insert(doctors).values({ ...values, userId: input.userId ?? null }).returning({ id: doctors.id });
      if (availability.length) {
        await tx.insert(doctorWeeklyAvailability).values(availability.map((item) => ({
          doctorId: doctor.id, weekday: item.weekday, startsAt: item.startsAt, endsAt: item.endsAt,
          breakStartsAt: item.breakStartsAt ?? null, breakEndsAt: item.breakEndsAt ?? null,
        })));
      }
      await tx.insert(consultationAuditLogs).values({
        actorUserId: admin.id, action: "doctor_created", metadata: { doctorId: doctor.id },
      });
      return doctor.id;
    });
    return NextResponse.json({ doctorId }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const admin = await requireAdmin();
    const input = profileSchema.safeExtend({ id: z.uuid() }).parse(await request.json());
    await db.transaction(async (tx) => {
      const [existing] = await tx.select().from(doctors).where(eq(doctors.id, input.id)).for("update").limit(1);
      if (!existing) throw new Error("Doctor not found.");
      if (input.userId && input.userId !== existing.userId) {
        const [account] = await tx.select({ id: users.id, role: users.role, emailVerified: users.emailVerified })
          .from(users).where(eq(users.id, input.userId)).for("update").limit(1);
        if (!account || !account.emailVerified || account.role !== "user") {
          throw new Error("Choose an existing verified customer account for doctor login.");
        }
        await tx.update(users).set({ role: "doctor", sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, account.id));
        await tx.insert(auditLogs).values({
          actorUserId: admin.id, targetUserId: account.id, action: "role_changed",
          oldValue: { role: "user" }, newValue: { role: "doctor" },
        });
      }
      if (existing.userId && existing.userId !== input.userId) {
        const [demoted] = await tx.update(users).set({
          role: "user", sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date(),
        }).where(and(
          eq(users.id, existing.userId), eq(users.role, "doctor"),
        )).returning({ id: users.id });
        if (demoted) await tx.insert(auditLogs).values({
          actorUserId: admin.id, targetUserId: demoted.id, action: "role_changed",
          oldValue: { role: "doctor" }, newValue: { role: "user" },
        });
      }
      const { id, availability, ...values } = input;
      await tx.update(doctors).set({ ...values, userId: input.userId ?? null, updatedAt: new Date() })
        .where(eq(doctors.id, id));
      await tx.delete(doctorWeeklyAvailability).where(eq(doctorWeeklyAvailability.doctorId, existing.id));
      if (availability.length) {
        await tx.insert(doctorWeeklyAvailability).values(availability.map((item) => ({
          doctorId: existing.id, weekday: item.weekday, startsAt: item.startsAt, endsAt: item.endsAt,
          breakStartsAt: item.breakStartsAt ?? null, breakEndsAt: item.breakEndsAt ?? null,
        })));
      }
      await tx.insert(consultationAuditLogs).values({
        actorUserId: admin.id, action: "doctor_updated", metadata: { doctorId: existing.id },
      });
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return errorResponse(error);
  }
}
