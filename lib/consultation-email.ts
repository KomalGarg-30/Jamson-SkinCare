import { eq } from "drizzle-orm";
import { after } from "next/server";
import { consultationBookings, doctors, users } from "@/db/schema";
import { db } from "@/lib/db";
import { sendEmailAfterResponse } from "@/lib/email";
import { formatIstDateTime } from "@/lib/consultations";
import { syncDoctorCalendarForBooking } from "@/lib/google-calendar";

type NoticeKind = "confirmed" | "rescheduled" | "cancelled" | "reminder" | "refunded" | "link_updated";
type CoordinatorNoticeKind = "confirmed" | "rescheduled" | "link_updated";

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character] || character);
}

function calendarText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function calendarInvite(doctorName: string, startsAt: Date, endsAt: Date, bookingId: string) {
  const utc = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Decotrin//Consultations//EN",
    "CALSCALE:GREGORIAN", "METHOD:REQUEST", "BEGIN:VEVENT",
    `UID:${bookingId}@decotrin`, `DTSTAMP:${utc(new Date())}`,
    `DTSTART:${utc(startsAt)}`, `DTEND:${utc(endsAt)}`,
    `SUMMARY:${calendarText(`Private consultation with ${doctorName}`)}`,
    "CLASS:PRIVATE", "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
}

export function coordinatorBookingNotice(input: {
  kind: CoordinatorNoticeKind;
  doctorName: string;
  patientName: string;
  patientEmail: string;
  patientPhone: string;
  startsAt: Date;
  meetingUrl: string | null;
}) {
  const action = input.kind === "confirmed" ? "New consultation booking"
    : input.kind === "rescheduled" ? "Consultation rescheduled"
      : "Consultation meeting link updated";
  const appointmentTime = formatIstDateTime(input.startsAt);
  const meetingLine = input.meetingUrl ? `Meeting link: ${input.meetingUrl}` : "Meeting link: Not added yet.";
  const text = [
    action,
    `Doctor: ${input.doctorName}`,
    `Patient: ${input.patientName}`,
    `Email: ${input.patientEmail}`,
    `Phone: ${input.patientPhone}`,
    `Appointment: ${appointmentTime} IST`,
    meetingLine,
    "Visit reasons and doctor notes are not included in email. Review them only in the secure doctor workspace.",
  ].join("\n");
  const join = input.meetingUrl
    ? `<p>Meeting link: <a href="${escapeHtml(input.meetingUrl)}">${escapeHtml(input.meetingUrl)}</a></p>`
    : "<p>Meeting link has not been added yet.</p>";
  return {
    subject: `${action} | Decotrin`,
    text,
    html: `<h1>${escapeHtml(action)}</h1><p>Doctor: ${escapeHtml(input.doctorName)}</p><p>Patient: ${escapeHtml(input.patientName)}</p><p>Email: ${escapeHtml(input.patientEmail)}</p><p>Phone: ${escapeHtml(input.patientPhone)}</p><p>Appointment: ${escapeHtml(appointmentTime)} IST</p>${join}<p>Visit reasons and doctor notes are not included in email. Review them only in the secure doctor workspace.</p>`,
  };
}

export async function notifyConsultation(bookingId: string, kind: NoticeKind) {
  try {
  if (kind === "confirmed" || kind === "rescheduled" || kind === "cancelled") {
    after(async () => { await syncDoctorCalendarForBooking(bookingId); });
  }
  const [record] = await db.select({
    id: consultationBookings.id,
    startsAt: consultationBookings.startsAt,
    endsAt: consultationBookings.endsAt,
    meetingUrl: consultationBookings.meetingUrl,
    patientEmail: consultationBookings.patientEmail,
    patientName: consultationBookings.patientName,
    patientPhone: consultationBookings.patientPhone,
    doctorName: doctors.name,
    doctorEmail: users.email,
    bookingNotificationEmails: doctors.bookingNotificationEmails,
  }).from(consultationBookings)
    .innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
    .leftJoin(users, eq(doctors.userId, users.id))
    .where(eq(consultationBookings.id, bookingId)).limit(1);
  if (!record) return;
  const formatted = formatIstDateTime(record.startsAt);
  const title = kind === "confirmed" ? "Consultation confirmed"
    : kind === "rescheduled" ? "Consultation rescheduled"
      : kind === "cancelled" ? "Consultation cancelled"
        : kind === "refunded" ? "Consultation refund processed"
          : kind === "link_updated" ? "Consultation meeting link updated"
        : "Consultation reminder";
  const detail = kind === "refunded"
    ? `A refund for your Decotrin consultation with ${record.doctorName} has been processed.`
    : kind === "cancelled"
    ? `Your consultation with ${record.doctorName} on ${formatted} has been cancelled.`
    : kind === "link_updated"
      ? `The meeting link for your consultation with ${record.doctorName} on ${formatted} is now available.`
    : `Your consultation with ${record.doctorName} is scheduled for ${formatted} IST.`;
  const join = kind !== "cancelled" && record.meetingUrl
    ? `<p><a href="${escapeHtml(record.meetingUrl)}">Join your consultation</a></p>`
    : "";
  const text = `${detail}${kind !== "cancelled" ? `\n\n${record.meetingUrl ? `Join: ${record.meetingUrl}` : "The meeting link will be available in My Consultations."}` : ""}`;
  const attachment = kind === "cancelled" || kind === "refunded" ? [] : [{
    filename: "decotrin-consultation.ics",
    content: Buffer.from(calendarInvite(record.doctorName, record.startsAt, record.endsAt, record.id)).toString("base64"),
    content_type: "text/calendar",
  }];
  const message = {
    subject: `${title} | Decotrin`,
    html: `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#29352d"><h1>${title}</h1><p>${escapeHtml(detail)}</p>${join}<p>Manage your appointment from My Consultations.</p></body></html>`,
    text,
    attachments: attachment,
  };
  sendEmailAfterResponse({ to: record.patientEmail, ...message });
  const coordinatorRecipients = [...new Set((record.bookingNotificationEmails || [])
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email && email !== record.patientEmail.toLowerCase()))];
  const assignedDoctorEmail = record.doctorEmail?.trim().toLowerCase();
  if (record.doctorEmail && !coordinatorRecipients.includes(assignedDoctorEmail || "")) {
    sendEmailAfterResponse({
      to: record.doctorEmail,
      ...message,
      text: kind === "refunded"
        ? `A consultation payment has been updated. Review the booking in your doctor workspace.`
        : kind === "cancelled"
        ? `A consultation scheduled for ${formatted} IST was cancelled.`
        : `You have a consultation scheduled for ${formatted} IST. Review patient details in your doctor workspace.`,
      html: `<p>${escapeHtml(kind === "cancelled" ? `A consultation scheduled for ${formatted} IST was cancelled.` : `You have a consultation scheduled for ${formatted} IST. Review patient details in your doctor workspace.`)}</p>${join}`,
    });
  }
  if (kind === "confirmed" || kind === "rescheduled" || kind === "link_updated") {
    const coordinatorMessage = coordinatorBookingNotice({
      kind, doctorName: record.doctorName, patientName: record.patientName,
      patientEmail: record.patientEmail, patientPhone: record.patientPhone,
      startsAt: record.startsAt, meetingUrl: record.meetingUrl,
    });
    for (const recipient of coordinatorRecipients) {
      sendEmailAfterResponse({ to: recipient, ...coordinatorMessage });
    }
  }
  } catch (error) {
    console.error("Consultation notification scheduling failed.", {
      name: error instanceof Error ? error.name : "UnknownError",
    });
  }
}
