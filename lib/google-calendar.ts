import { and, eq, isNotNull, or, gt } from "drizzle-orm";
import {
  consultationAuditLogs, consultationBookings, doctors,
} from "@/db/schema";
import { decryptPrivateValue, encryptPrivateValue } from "@/lib/consultations";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";

type GoogleTokenResponse = { access_token?: string; refresh_token?: string };
type GoogleEventResponse = { id?: string };

function googleCredentials() {
  const env = getEnv();
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error("Google Calendar is not configured.");
  }
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
}

async function accessToken(encryptedRefreshToken: string) {
  const { clientId, clientSecret } = googleCredentials();
  const refreshToken = decryptPrivateValue(encryptedRefreshToken);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("Google Calendar authorization needs attention.");
  const token = await response.json() as GoogleTokenResponse;
  if (!token.access_token) throw new Error("Google Calendar did not return an access token.");
  return token.access_token;
}

function eventLookupUrl(bookingId: string) {
  const query = new URLSearchParams({
    privateExtendedProperty: `decotrinBookingId=${bookingId}`,
    maxResults: "20",
  });
  return `https://www.googleapis.com/calendar/v3/calendars/primary/events?${query}`;
}

async function findEvents(token: string, bookingId: string) {
  const response = await fetch(eventLookupUrl(bookingId), {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("Google Calendar events could not be checked.");
  const result = await response.json() as { items?: GoogleEventResponse[] };
  return (result.items || []).filter((item) => item.id);
}

async function deleteEvent(token: string, eventId: string) {
  const response = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
    { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12_000) },
  );
  if (!response.ok && response.status !== 404 && response.status !== 410) {
    throw new Error("A Google Calendar event could not be removed.");
  }
}

export function privateConsultationEvent(input: {
  bookingId: string;
  startsAt: Date;
  endsAt: Date;
}) {
  return {
    summary: "Private Decotrin consultation",
    description: "Private appointment. Details are available in your secure Decotrin doctor workspace.",
    visibility: "private",
    transparency: "opaque",
    start: { dateTime: input.startsAt.toISOString(), timeZone: "Asia/Kolkata" },
    end: { dateTime: input.endsAt.toISOString(), timeZone: "Asia/Kolkata" },
    extendedProperties: { private: { decotrinBookingId: input.bookingId } },
  };
}

export async function syncDoctorCalendarForBooking(bookingId: string) {
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() - 2 * 60_000);
  const claim = await db.transaction(async (tx) => {
    const [record] = await tx.select({
      id: consultationBookings.id, startsAt: consultationBookings.startsAt,
      endsAt: consultationBookings.endsAt, status: consultationBookings.status,
      eventId: consultationBookings.googleCalendarEventId,
      pending: consultationBookings.calendarSyncPending,
      startedAt: consultationBookings.calendarSyncStartedAt,
      refreshToken: doctors.googleCalendarRefreshToken,
    }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
      .where(eq(consultationBookings.id, bookingId)).for("update").limit(1);
    if (!record || !record.pending) return { state: "skipped" as const };
    if (record.startedAt && record.startedAt > leaseExpiresAt) return { state: "in_progress" as const };
    if (record.status !== "confirmed" && record.status !== "cancelled") {
      await tx.update(consultationBookings).set({
        calendarSyncPending: false, calendarSyncStartedAt: null, updatedAt: now,
      }).where(eq(consultationBookings.id, bookingId));
      return { state: "skipped" as const };
    }
    if (!record.refreshToken) {
      await tx.update(consultationBookings).set({
        calendarSyncPending: false, calendarSyncStartedAt: null, updatedAt: now,
      }).where(eq(consultationBookings.id, bookingId));
      return { state: "not_connected" as const };
    }
    const refreshToken = record.refreshToken;
    await tx.update(consultationBookings).set({
      calendarSyncStartedAt: now, updatedAt: now,
    }).where(eq(consultationBookings.id, bookingId));
    return { state: "claimed" as const, record, refreshToken, leaseStartedAt: now };
  });
  if (claim.state !== "claimed") return claim.state;

  try {
    const record = claim.record;
    const token = await accessToken(claim.refreshToken);
    const discoveredEvents = await findEvents(token, record.id);
    const eventIds = [...new Set([record.eventId, ...discoveredEvents.map((event) => event.id)]
      .filter((id): id is string => Boolean(id)))];
    let eventId: string | null = null;
    if (record.status === "cancelled") {
      await Promise.all(eventIds.map((id) => deleteEvent(token, id)));
    } else {
      const event = privateConsultationEvent({ ...record, bookingId: record.id });
      eventId = eventIds[0] || null;
      if (eventId) {
        const response = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
          {
            method: "PATCH",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(event),
            signal: AbortSignal.timeout(12_000),
          },
        );
        if (response.status === 404 || response.status === 410) eventId = null;
        else if (!response.ok) throw new Error("Google Calendar event could not be updated.");
      }
      if (!eventId) {
        const response = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(12_000),
        });
        if (!response.ok) throw new Error("Google Calendar event could not be created.");
        const created = await response.json() as GoogleEventResponse;
        if (!created.id) throw new Error("Google Calendar did not return an event ID.");
        eventId = created.id;
      }
    }
    const [updated] = await db.update(consultationBookings).set({
      googleCalendarEventId: eventId, calendarSyncPending: false,
      calendarSyncStartedAt: null, updatedAt: new Date(),
    }).where(and(
      eq(consultationBookings.id, bookingId),
      eq(consultationBookings.calendarSyncStartedAt, claim.leaseStartedAt),
    )).returning({ id: consultationBookings.id });
    return updated ? "synced" as const : "skipped" as const;
  } catch (error) {
    await db.update(consultationBookings).set({
      calendarSyncStartedAt: null, updatedAt: new Date(),
    }).where(and(
      eq(consultationBookings.id, bookingId),
      eq(consultationBookings.calendarSyncStartedAt, claim.leaseStartedAt),
    ));
    await db.transaction(async (tx) => {
      const [booking] = await tx.select({ id: consultationBookings.id })
        .from(consultationBookings).where(eq(consultationBookings.id, bookingId)).limit(1);
      if (booking) await tx.insert(consultationAuditLogs).values({
        bookingId, action: "google_calendar_sync_failed",
      });
    });
    console.error("Google Calendar synchronization failed.", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return "failed" as const;
  }
}

export async function connectDoctorGoogleCalendar(input: {
  doctorId: string;
  actorUserId: string;
  refreshToken: string;
  email: string;
}) {
  const encryptedToken = encryptPrivateValue(input.refreshToken);
  await db.transaction(async (tx) => {
    const [doctor] = await tx.select({
      id: doctors.id, calendarEmail: doctors.googleCalendarEmail,
      refreshToken: doctors.googleCalendarRefreshToken,
    }).from(doctors).where(eq(doctors.id, input.doctorId)).for("update").limit(1);
    if (!doctor) throw new Error("Doctor profile not found.");
    if (doctor.refreshToken && doctor.calendarEmail && doctor.calendarEmail !== input.email) {
      throw new Error("Disconnect the current Google account before connecting a different one.");
    }
    await tx.update(doctors).set({
      googleCalendarEmail: input.email,
      googleCalendarRefreshToken: encryptedToken,
      googleCalendarConnectedAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(doctors.id, input.doctorId));
    await tx.update(consultationBookings).set({
      calendarSyncPending: true, calendarSyncStartedAt: null, updatedAt: new Date(),
    })
      .where(and(
        eq(consultationBookings.doctorId, input.doctorId),
        or(
          and(eq(consultationBookings.status, "confirmed"), gt(consultationBookings.startsAt, new Date())),
          and(eq(consultationBookings.status, "cancelled"), isNotNull(consultationBookings.googleCalendarEventId)),
        ),
      ));
    await tx.insert(consultationAuditLogs).values({
      actorUserId: input.actorUserId, action: "doctor_google_calendar_connected",
    });
  });
}

export async function disconnectDoctorGoogleCalendar(doctorId: string, actorUserId: string) {
  const [doctor] = await db.select({
    refreshToken: doctors.googleCalendarRefreshToken,
  }).from(doctors).where(eq(doctors.id, doctorId)).limit(1);
  if (!doctor?.refreshToken) return;
  const token = await accessToken(doctor.refreshToken);
  const events = await db.select({
    id: consultationBookings.id, eventId: consultationBookings.googleCalendarEventId,
  }).from(consultationBookings).where(and(
    eq(consultationBookings.doctorId, doctorId),
    or(isNotNull(consultationBookings.googleCalendarEventId), eq(consultationBookings.calendarSyncPending, true)),
  ));
  for (const event of events) {
    const matches = await findEvents(token, event.id);
    const eventIds = [...new Set([event.eventId, ...matches.map((item) => item.id)]
      .filter((id): id is string => Boolean(id)))];
    await Promise.all(eventIds.map((eventId) => deleteEvent(token, eventId)));
  }
  const revoke = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: decryptPrivateValue(doctor.refreshToken) }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!revoke.ok) throw new Error("Google Calendar access could not be revoked; try again.");
  await db.transaction(async (tx) => {
    await tx.update(doctors).set({
      googleCalendarEmail: null, googleCalendarRefreshToken: null,
      googleCalendarConnectedAt: null, updatedAt: new Date(),
    }).where(eq(doctors.id, doctorId));
    await tx.update(consultationBookings).set({
      googleCalendarEventId: null, calendarSyncPending: false,
      calendarSyncStartedAt: null, updatedAt: new Date(),
    }).where(eq(consultationBookings.doctorId, doctorId));
    await tx.insert(consultationAuditLogs).values({
      actorUserId, action: "doctor_google_calendar_disconnected",
    });
  });
}
