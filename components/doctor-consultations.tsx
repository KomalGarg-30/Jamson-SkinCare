"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, Clock3 } from "lucide-react";
import { formatPrice } from "@/lib/utils";
import { useToast } from "@/components/toast-provider";
import { MonthCalendar, type ConsultationCalendarEntry } from "@/components/month-calendar";

type Consult = {
  id: string; patientName: string; patientEmail: string; patientPhone: string;
  startsAt: string; endsAt: string; status: string; paymentStatus: string;
  reason: string; notes: string; meetingUrl: string | null; price: number;
};
type TimeOff = { id: string; startsAt: string; endsAt: string };
type CalendarConnection = { connected: boolean; email: string | null };

function istDateTime(value: string) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

function istDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(value);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

function istMonth(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit",
  }).formatToParts(value);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

function localInputToIstIso(value: string) {
  return new Date(`${value}:00+05:30`).toISOString();
}

export function DoctorConsultations() {
  const [bookings, setBookings] = useState<Consult[]>([]);
  const [timeOff, setTimeOff] = useState<TimeOff[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [calendarMonth, setCalendarMonth] = useState("");
  const [view, setView] = useState<"list" | "calendar">("calendar");
  const [calendar, setCalendar] = useState<CalendarConnection>({ connected: false, email: null });
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const router = useRouter();
  const toast = useToast();
  useEffect(() => { setCalendarMonth(istMonth(new Date())); }, []);
  const load = useCallback(async () => {
    try {
      const [bookingResponse, offResponse, calendarResponse] = await Promise.all([
        fetch("/api/doctor/consultations"), fetch("/api/doctor/time-off"),
        fetch("/api/doctor/google-calendar"),
      ]);
      if (bookingResponse.status === 401 || offResponse.status === 401 || calendarResponse.status === 401) {
        router.push(`/login?next=${encodeURIComponent("/doctor")}`);
        return;
      }
      const [bookingData, offData, calendarData] = await Promise.all([
        bookingResponse.json(), offResponse.json(), calendarResponse.json(),
      ]);
      if (!bookingResponse.ok) throw new Error(bookingData.error || "Your bookings could not be loaded.");
      if (!offResponse.ok) throw new Error(offData.error || "Your time off could not be loaded.");
      if (!calendarResponse.ok) throw new Error(calendarData.error || "Google Calendar status could not be loaded.");
      setBookings(bookingData.consultations);
      setTimeOff(offData.timeOff);
      setCalendar(calendarData);
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The doctor workspace could not be loaded."); }
    finally { setLoading(false); }
  }, [router]);
  useEffect(() => { void load(); }, [load]);
  async function update(bookingId: string, values: { notes?: string; meetingUrl?: string | null; status?: "completed" | "no_show" }) {
    setBusy(bookingId); setError("");
    const response = await fetch(`/api/doctor/consultations/${bookingId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(values),
    });
    const result = await response.json();
    if (!response.ok) setError(result.error || "The booking could not be updated.");
    else { toast("Consultation updated."); await load(); }
    setBusy("");
  }
  async function addTimeOff(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const response = await fetch("/api/doctor/time-off", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ startsAt: localInputToIstIso(from), endsAt: localInputToIstIso(to) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Time off could not be saved.");
      setFrom(""); setTo(""); toast("Time off added."); await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Time off could not be saved."); }
  }
  async function removeTimeOff(id: string) {
    const response = await fetch(`/api/doctor/time-off?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Time off could not be removed.");
    else await load();
  }
  async function disconnectCalendar() {
    if (!window.confirm("Disconnect Google Calendar and remove Decotrin consultation events from it?")) return;
    setCalendarBusy(true);
    try {
      const response = await fetch("/api/doctor/google-calendar", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Google Calendar could not be disconnected.");
      toast("Google Calendar disconnected.");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Google Calendar could not be disconnected.");
    } finally { setCalendarBusy(false); }
  }
  if (loading) return <div className="container-page animate-pulse py-16"><div className="h-10 w-64 rounded bg-sand" /></div>;
  const calendarEntries: ConsultationCalendarEntry[] = bookings.map((booking) => ({
    id: booking.id, startsAt: booking.startsAt, endsAt: booking.endsAt,
    title: booking.patientName, detail: "Patient consultation",
    status: booking.status,
  }));
  return <div className="container-page grid items-start gap-6 py-6 sm:py-8 lg:grid-cols-[220px_minmax(0,1fr)]">
    <aside className="self-start rounded-2xl border border-ink/5 bg-white p-3 shadow-sm lg:sticky lg:top-24">
      <p className="px-3 pb-3 pt-2 font-serif text-xl">Doctor workspace</p>
      <nav aria-label="Doctor workspace" className="grid grid-cols-3 gap-1 lg:grid-cols-1">
        <a className="admin-nav-link" href="#appointments"><CalendarDays size={17} />Appointments</a>
        <a className="admin-nav-link" href="#time-off"><Clock3 size={17} />Time off</a>
        <a className="admin-nav-link" href="#calendar-sync"><CalendarDays size={17} />Calendar sync</a>
      </nav>
    </aside>
    <section className="min-w-0 py-3 sm:py-5">
    <p className="eyebrow">Private clinician workspace</p><h1 className="mt-3 font-serif text-4xl">Your consultations</h1>
    <p className="mt-3 text-sm text-ink/60">Patient details and visit notes are visible only to you and authorised administrators.</p>
    {error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
    <section id="calendar-sync" className="mt-8 rounded-2xl bg-white p-5 sm:p-7">
      <p className="eyebrow">Calendar sync</p><h2 className="mt-2 font-serif text-2xl">Google Calendar</h2>
      <p className="mt-2 text-sm leading-6 text-ink/60">Private events sync one-way to your primary calendar. Events contain appointment time and a generic title only—never patient names or visit details.</p>
      {calendar.connected
        ? <div className="mt-4 flex flex-wrap items-center gap-3"><p className="text-sm">Connected as <strong>{calendar.email}</strong></p><button type="button" className="button-secondary" disabled={calendarBusy} onClick={() => void disconnectCalendar()}>{calendarBusy ? "Disconnecting…" : "Disconnect calendar"}</button></div>
        : <a className="button-primary mt-4 inline-block" href="/api/doctor/google-calendar/connect">Connect Google Calendar</a>}
    </section>
    <section id="time-off" className="mt-8 rounded-2xl bg-white p-5 sm:p-7"><h2 className="font-serif text-2xl">Block time off</h2>
      <form className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={addTimeOff}>
        <label className="grid gap-1 text-sm">From (IST)<input className="field" type="datetime-local" value={from} min={`${istDate(new Date())}T00:00`} required onChange={(event) => setFrom(event.target.value)} /></label>
        <label className="grid gap-1 text-sm">Until (IST)<input className="field" type="datetime-local" value={to} min={from || `${istDate(new Date())}T00:00`} required onChange={(event) => setTo(event.target.value)} /></label>
        <button className="button-primary self-end">Add block</button>
      </form>
      {timeOff.length > 0 && <div className="mt-4 flex flex-wrap gap-2">{timeOff.map((item) => <span key={item.id} className="flex items-center gap-2 rounded-full bg-sand px-3 py-2 text-xs">{istDateTime(item.startsAt)}–{istDateTime(item.endsAt)} <button aria-label="Remove time off" onClick={() => removeTimeOff(item.id)} className="font-bold">×</button></span>)}</div>}
    </section>
    <div id="appointments" className="mt-8 flex gap-2" role="group" aria-label="Consultation display">
      <button type="button" className={view === "calendar" ? "button-primary" : "button-secondary"} onClick={() => setView("calendar")}>Calendar</button>
      <button type="button" className={view === "list" ? "button-primary" : "button-secondary"} onClick={() => setView("list")}>List</button>
    </div>
    {view === "calendar" && calendarMonth && <div className="mt-4"><MonthCalendar month={calendarMonth} onMonthChange={setCalendarMonth} entries={calendarEntries} /></div>}
    {view === "list" && <div className="mt-8 grid gap-4">{bookings.map((booking) => <article id={`doctor-booking-${booking.id}`} key={booking.id} className="rounded-2xl bg-white p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs uppercase tracking-wide text-sage-dark">{booking.status.replace("_", " ")}</p><h2 className="mt-1 font-serif text-2xl">{booking.patientName}</h2><p className="mt-1 text-sm text-ink/60">{istDateTime(booking.startsAt)} IST · {booking.patientPhone} · {booking.patientEmail}</p></div><p className="font-medium">{booking.price ? formatPrice(booking.price) : "Free"}</p></div>
      <div className="mt-5 rounded-xl bg-sand/60 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-ink/55">Patient’s reason for visit</p><p className="mt-2 whitespace-pre-wrap text-sm leading-6">{booking.reason}</p></div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="grid gap-2 text-sm font-medium sm:col-span-2">Private consultation notes<textarea className="field min-h-24" defaultValue={booking.notes} maxLength={5000} id={`notes-${booking.id}`} /></label>
        <label className="grid gap-2 text-sm font-medium sm:col-span-2">Meeting link (HTTPS)<input className="field" defaultValue={booking.meetingUrl || ""} id={`meeting-${booking.id}`} placeholder="https://…" /></label>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button className="button-primary" disabled={busy === booking.id} onClick={() => update(booking.id, {
          notes: (document.getElementById(`notes-${booking.id}`) as HTMLTextAreaElement).value,
          meetingUrl: (document.getElementById(`meeting-${booking.id}`) as HTMLInputElement).value || null,
        })}>{busy === booking.id ? "Saving…" : "Save notes & meeting link"}</button>
        {booking.status === "confirmed" && <><button className="button-secondary" disabled={busy === booking.id} onClick={() => update(booking.id, { status: "completed" })}>Mark completed</button><button className="button-secondary" disabled={busy === booking.id} onClick={() => update(booking.id, { status: "no_show" })}>Mark no-show</button></>}
      </div>
    </article>)}</div>}
    {view === "list" && !bookings.length && <div className="mt-8 rounded-2xl bg-white p-10 text-center text-sm text-ink/60">You don’t have any consultations yet.</div>}
    </section>
  </div>;
}
