"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/toast-provider";
import { MonthCalendar, type ConsultationCalendarEntry } from "@/components/month-calendar";
import { consultationPriceFromRupees } from "@/lib/consultations";
import { formatPrice } from "@/lib/utils";

type Availability = {
  id?: string; weekday: number; startsAt: string; endsAt: string;
  breakStartsAt?: string | null; breakEndsAt?: string | null;
};
type TimeOff = { id: string; startsAt: string; endsAt: string };
type Doctor = {
  id: string; userId: string | null; slug: string; name: string; photoUrl: string | null;
  qualification: string; specialisation: string; registrationNumber: string; registrationCouncil: string;
  experienceYears: number; languages: string[]; description: string; isFree: boolean; price: number;
  durationMinutes: number; bufferMinutes: number; minNoticeMinutes: number; advanceBookingDays: number;
  bookingNotificationEmails: string[];
  isVisible: boolean; position: number; availability: Availability[]; timeOff: TimeOff[];
};
type Account = { id: string; name: string; email: string };
type Refund = { id: string; providerRefundId: string | null; amount: number; status: string; reason: string };
type Booking = {
  id: string; doctorId: string; doctorName: string; patientName: string; patientEmail: string; patientPhone: string;
  startsAt: string; endsAt: string; price: number; status: string; paymentStatus: string;
  reason: string; notes: string; meetingUrl: string | null; paymentId: string | null;
  providerOrderId: string | null; providerPaymentId: string | null; paymentAmount: number | null;
  paymentRecordStatus: string | null; refundedAmount: number | null;
  refunds: Refund[];
};

const weekdays = [
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
  { value: 0, label: "Sunday" },
];

function localInputToIstIso(value: string) {
  return new Date(`${value}:00+05:30`).toISOString();
}

function asLocalInput(value: string) {
  const date = new Date(value);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

function showIst(value: string) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

function istMonth(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit",
  }).formatToParts(value);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

function normalizeDoctorSlug(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const blankDraft = {
  id: "", userId: "", slug: "", name: "", photoUrl: "", qualification: "", specialisation: "",
  registrationNumber: "", registrationCouncil: "", experienceYears: "0", languages: "",
  description: "", isFree: false, priceRupees: "0", durationMinutes: "15", bufferMinutes: "0",
  minNoticeMinutes: "60", advanceBookingDays: "30", isVisible: true, position: "0",
  bookingNotificationEmails: "",
  availability: [] as Availability[],
};

export function AdminConsultations() {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [draft, setDraft] = useState(blankDraft);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState("");
  const [calendarEntries, setCalendarEntries] = useState<ConsultationCalendarEntry[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarError, setCalendarError] = useState("");
  const [view, setView] = useState<"list" | "calendar">("list");
  const [policy, setPolicy] = useState({ cancelBeforeHours: 24, refundPercent: 100 });
  const [holidayStarts, setHolidayStarts] = useState("");
  const [holidayEnds, setHolidayEnds] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();

  useEffect(() => { setCalendarMonth(istMonth(new Date())); }, []);
  const loadDoctors = useCallback(async () => {
    const response = await fetch("/api/admin/doctors");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Doctors could not be loaded.");
    setDoctors(result.doctors);
    setAccounts(result.accounts);
  }, []);
  const loadBookings = useCallback(async () => {
    const params = new URLSearchParams({ status, page: String(page) });
    if (query.trim()) params.set("q", query.trim());
    const response = await fetch(`/api/admin/consultations?${params}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Consultations could not be loaded.");
    setBookings(result.consultations);
    setHasMore(result.hasMore);
  }, [page, query, status]);
  useEffect(() => {
    Promise.all([
      fetch("/api/admin/consultations/policy").then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Cancellation policy could not be loaded.");
        setPolicy(result);
      }),
      loadDoctors(), loadBookings(),
    ]).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Admin consultations could not be loaded."))
      .finally(() => setLoading(false));
  }, [loadDoctors, loadBookings]);
  useEffect(() => {
    const timer = window.setTimeout(() => loadBookings().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : "Bookings could not be loaded.")), 200);
    return () => window.clearTimeout(timer);
  }, [loadBookings]);
  useEffect(() => {
    if (view !== "calendar" || !calendarMonth) return;
    const controller = new AbortController();
    async function loadCalendar() {
      setCalendarLoading(true);
      setCalendarError("");
      try {
        const entries: ConsultationCalendarEntry[] = [];
        let currentPage = 1;
        let hasMore = true;
        while (hasMore) {
          const response = await fetch(`/api/admin/consultations/calendar?month=${encodeURIComponent(calendarMonth)}&page=${currentPage}`, { signal: controller.signal });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Calendar bookings could not be loaded.");
          entries.push(...result.consultations);
          hasMore = result.hasMore;
          currentPage += 1;
        }
        if (!controller.signal.aborted) setCalendarEntries(entries);
      } catch (reason) {
        if (!controller.signal.aborted) setCalendarError(reason instanceof Error ? reason.message : "Calendar bookings could not be loaded.");
      } finally {
        if (!controller.signal.aborted) setCalendarLoading(false);
      }
    }
    void loadCalendar();
    return () => controller.abort();
  }, [calendarMonth, view]);

  function editDoctor(doctor: Doctor) {
    setDraft({
      id: doctor.id, userId: doctor.userId || "", slug: doctor.slug, name: doctor.name,
      photoUrl: doctor.photoUrl || "", qualification: doctor.qualification,
      specialisation: doctor.specialisation, registrationNumber: doctor.registrationNumber,
      registrationCouncil: doctor.registrationCouncil, experienceYears: String(doctor.experienceYears),
      languages: doctor.languages.join(", "), description: doctor.description, isFree: doctor.isFree,
      priceRupees: (doctor.price / 100).toFixed(2), durationMinutes: String(doctor.durationMinutes),
      bufferMinutes: String(doctor.bufferMinutes), minNoticeMinutes: String(doctor.minNoticeMinutes),
      advanceBookingDays: String(doctor.advanceBookingDays), isVisible: doctor.isVisible,
      position: String(doctor.position),
      bookingNotificationEmails: doctor.bookingNotificationEmails.join(", "),
      availability: doctor.availability.map(({ weekday, startsAt, endsAt, breakStartsAt, breakEndsAt }) =>
        ({ weekday, startsAt, endsAt, breakStartsAt, breakEndsAt })),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function setDayAvailability(weekday: number, enabled: boolean) {
    setDraft((current) => {
      const otherDays = current.availability.filter((item) => item.weekday !== weekday);
      return {
        ...current,
        availability: enabled
          ? [...otherDays, { weekday, startsAt: "09:00", endsAt: "17:00" }]
          : otherDays,
      };
    });
  }

  function updateAvailabilityTime(weekday: number, index: number, field: "startsAt" | "endsAt", value: string) {
    setDraft((current) => {
      let dayIndex = -1;
      const availability = current.availability.map((item) => {
        if (item.weekday !== weekday) return item;
        dayIndex += 1;
        return dayIndex === index ? { ...item, [field]: value } : item;
      });
      return { ...current, availability };
    });
  }

  function setAvailabilityBreak(weekday: number, index: number, enabled: boolean) {
    setDraft((current) => {
      let dayIndex = -1;
      const availability = current.availability.map((item) => {
        if (item.weekday !== weekday) return item;
        dayIndex += 1;
        if (dayIndex !== index) return item;
        return {
          ...item,
          breakStartsAt: enabled ? "13:00" : null,
          breakEndsAt: enabled ? "14:00" : null,
        };
      });
      return { ...current, availability };
    });
  }

  function updateAvailabilityBreakTime(
    weekday: number, index: number, field: "breakStartsAt" | "breakEndsAt", value: string,
  ) {
    setDraft((current) => {
      let dayIndex = -1;
      const availability = current.availability.map((item) => {
        if (item.weekday !== weekday) return item;
        dayIndex += 1;
        return dayIndex === index ? { ...item, [field]: value } : item;
      });
      return { ...current, availability };
    });
  }

  function addAvailabilityBlock(weekday: number) {
    setDraft((current) => {
      const windows = current.availability.filter((item) => item.weekday === weekday);
      const startsAt = windows.length
        ? [...windows].sort((a, b) => a.endsAt.localeCompare(b.endsAt)).at(-1)!.endsAt
        : "09:00";
      const [hour, minute] = startsAt.split(":").map(Number);
      const endsAt = `${String(Math.min(23, hour + 3)).padStart(2, "0")}:${hour + 3 > 23 ? "59" : String(minute).padStart(2, "0")}`;
      if (startsAt >= "23:59" || startsAt >= endsAt) return current;
      return {
        ...current,
        availability: [...current.availability, { weekday, startsAt, endsAt }],
      };
    });
  }

  function removeAvailabilityBlock(weekday: number, index: number) {
    setDraft((current) => {
      let dayIndex = -1;
      return {
        ...current,
        availability: current.availability.filter((item) => {
          if (item.weekday !== weekday) return true;
          dayIndex += 1;
          return dayIndex !== index;
        }),
      };
    });
  }

  async function saveDoctor(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const slug = normalizeDoctorSlug(draft.slug) || normalizeDoctorSlug(draft.name);
      if (slug.length < 2) throw new Error("Enter a doctor name or profile slug with at least two letters or numbers.");
      const price = consultationPriceFromRupees(draft.isFree, Number(draft.priceRupees));
      const payload = {
        ...(draft.id ? { id: draft.id } : {}),
        userId: draft.userId || null, slug, name: draft.name,
        photoUrl: draft.photoUrl || null, qualification: draft.qualification,
        specialisation: draft.specialisation, registrationNumber: draft.registrationNumber,
        registrationCouncil: draft.registrationCouncil, experienceYears: Number(draft.experienceYears),
        languages: draft.languages.split(",").map((value) => value.trim()).filter(Boolean),
        bookingNotificationEmails: [...new Set(draft.bookingNotificationEmails
          .split(/[,\n;]/).map((value) => value.trim().toLowerCase()).filter(Boolean))],
        description: draft.description, isFree: draft.isFree, price,
        durationMinutes: Number(draft.durationMinutes), bufferMinutes: Number(draft.bufferMinutes),
        minNoticeMinutes: Number(draft.minNoticeMinutes), advanceBookingDays: Number(draft.advanceBookingDays),
        isVisible: draft.isVisible, position: Number(draft.position), availability: draft.availability,
      };
      const response = await fetch("/api/admin/doctors", {
        method: draft.id ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Doctor profile could not be saved.");
      toast(draft.id ? "Doctor profile updated." : "Doctor added.");
      setDraft(blankDraft);
      await loadDoctors();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Doctor profile could not be saved."); }
    finally { setBusy(false); }
  }
  async function savePolicy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/admin/consultations/policy", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(policy),
    });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Policy could not be saved.");
    else toast("Cancellation and refund policy saved.");
  }
  async function addHoliday(doctorId: string) {
    const response = await fetch(`/api/admin/doctors/${doctorId}/time-off`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ startsAt: localInputToIstIso(holidayStarts), endsAt: localInputToIstIso(holidayEnds) }),
    });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Holiday could not be saved.");
    else { setHolidayStarts(""); setHolidayEnds(""); toast("Doctor holiday added."); await loadDoctors(); }
  }
  async function removeHoliday(doctorId: string, timeOffId: string) {
    const response = await fetch(`/api/admin/doctors/${doctorId}/time-off?timeOffId=${encodeURIComponent(timeOffId)}`, { method: "DELETE" });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Holiday could not be removed.");
    else await loadDoctors();
  }
  async function changeBooking(id: string, action: string, value?: string) {
    setBusy(true); setError("");
    let body: Record<string, string> = { action };
    if (action === "reschedule") body = { action, startsAt: localInputToIstIso(value || "") };
    if (action === "meeting_link") body = { action, meetingUrl: value || "" };
    if (action === "refund") {
      const amount = window.prompt("Refund amount in ₹");
      if (!amount) { setBusy(false); return; }
      const reason = window.prompt("Refund reason") || "Admin consultation refund";
      const response = await fetch(`/api/admin/consultations/${id}/refund`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount: Math.round(Number(amount) * 100), reason }),
      });
      const result = await response.json();
      if (!response.ok) setError(result.error || "Refund could not be requested.");
      else { toast("Refund request sent to Razorpay."); await loadBookings(); }
      setBusy(false);
      return;
    }
    const response = await fetch(`/api/admin/consultations/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Consultation could not be updated.");
    else { toast("Consultation updated."); await loadBookings(); }
    setBusy(false);
  }
  if (loading) return <div className="animate-pulse"><div className="h-10 w-72 rounded bg-sand" /></div>;
  return <div>
    <p className="eyebrow">Administer clinical appointments</p><h1 className="mt-3 font-serif text-4xl">Consultations</h1>
    {error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
    <section className="mt-7 rounded-2xl bg-white p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4"><div><p className="eyebrow">Doctor profiles</p><h2 className="mt-2 font-serif text-2xl">{draft.id ? "Edit doctor" : "Add a doctor"}</h2></div>
        {draft.id && <button className="button-secondary" type="button" onClick={() => setDraft(blankDraft)}>Cancel edit</button>}</div>
      <form className="mt-5 grid gap-3 sm:grid-cols-2" onSubmit={saveDoctor}>
        <label className="grid gap-1 text-sm">Doctor login account<select className="field" value={draft.userId} onChange={(event) => setDraft({ ...draft, userId: event.target.value })}><option value="">No login account assigned</option>{accounts.map((account) => <option value={account.id} key={account.id}>{account.name} · {account.email}</option>)}</select></label>
        <label className="grid gap-1 text-sm">Public profile slug<input className="field" value={draft.slug} onChange={(event) => setDraft({ ...draft, slug: event.target.value })} placeholder="dr-ria-sharma" /><span className="text-xs text-ink/55">Spaces and punctuation become hyphens; blank uses the doctor’s name.</span></label>
        <label className="grid gap-1 text-sm">Full name<input className="field" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required /></label>
        <label className="grid gap-1 text-sm">Photo URL<input className="field" type="url" value={draft.photoUrl} onChange={(event) => setDraft({ ...draft, photoUrl: event.target.value })} placeholder="https://…" /></label>
        <label className="grid gap-1 text-sm">Qualification<input className="field" value={draft.qualification} onChange={(event) => setDraft({ ...draft, qualification: event.target.value })} required /></label>
        <label className="grid gap-1 text-sm">Specialisation<input className="field" value={draft.specialisation} onChange={(event) => setDraft({ ...draft, specialisation: event.target.value })} required /></label>
        <label className="grid gap-1 text-sm">Medical registration number<input className="field" value={draft.registrationNumber} onChange={(event) => setDraft({ ...draft, registrationNumber: event.target.value })} required /></label>
        <label className="grid gap-1 text-sm">Registration council<input className="field" value={draft.registrationCouncil} onChange={(event) => setDraft({ ...draft, registrationCouncil: event.target.value })} required /></label>
        <label className="grid gap-1 text-sm">Experience (years)<input className="field" type="number" min="0" value={draft.experienceYears} onChange={(event) => setDraft({ ...draft, experienceYears: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">Languages (comma-separated)<input className="field" value={draft.languages} onChange={(event) => setDraft({ ...draft, languages: event.target.value })} placeholder="Hindi, English" /></label>
        <fieldset className="grid gap-2 sm:col-span-2">
          <legend className="text-sm font-medium">Consultation pricing</legend>
          <div className="flex flex-wrap gap-5">
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="consultation-pricing" checked={!draft.isFree} onChange={() => setDraft({ ...draft, isFree: false })} /> Paid consultation</label>
            <label className="flex items-center gap-2 text-sm"><input type="radio" name="consultation-pricing" checked={draft.isFree} onChange={() => setDraft({ ...draft, isFree: true })} /> Free consultation</label>
          </div>
        </fieldset>
        <label className="grid gap-1 text-sm">Price (₹)<input className="field" type="number" min={draft.isFree ? "0" : "0.01"} step="0.01" value={draft.priceRupees} disabled={draft.isFree} required={!draft.isFree} onChange={(event) => setDraft({ ...draft, priceRupees: event.target.value })} /><span className="text-xs text-ink/55">{draft.isFree ? "This profile is free. Choose Paid consultation to charge a fee." : "This amount will be charged for each consultation."}</span></label>
        <label className="grid gap-1 text-sm">Duration (minutes)<input className="field" type="number" min="5" max="180" value={draft.durationMinutes} onChange={(event) => setDraft({ ...draft, durationMinutes: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">Buffer (minutes)<input className="field" type="number" min="0" max="120" value={draft.bufferMinutes} onChange={(event) => setDraft({ ...draft, bufferMinutes: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">Minimum notice (minutes)<input className="field" type="number" min="0" value={draft.minNoticeMinutes} onChange={(event) => setDraft({ ...draft, minNoticeMinutes: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">Book up to (days ahead)<input className="field" type="number" min="1" max="365" value={draft.advanceBookingDays} onChange={(event) => setDraft({ ...draft, advanceBookingDays: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">Display order<input className="field" type="number" min="0" value={draft.position} onChange={(event) => setDraft({ ...draft, position: event.target.value })} /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isVisible} onChange={(event) => setDraft({ ...draft, isVisible: event.target.checked })} /> Visible in customer directory</label>
        <label className="grid gap-1 text-sm sm:col-span-2">Profile description<textarea className="field min-h-24" value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} required /></label>
        <label className="grid gap-1 text-sm sm:col-span-2">Booking notification emails<textarea className="field min-h-20" value={draft.bookingNotificationEmails} onChange={(event) => setDraft({ ...draft, bookingNotificationEmails: event.target.value })} placeholder="care-team@example.com, coordinator@example.com" /><span className="text-xs text-ink/55">Up to 10 addresses, separated by commas or new lines. They receive the patient’s name, email, phone, appointment time, and meeting link if available. Visit reasons and doctor notes are never emailed.</span></label>
        <fieldset className="grid gap-4 rounded-xl border border-ink/10 p-4 sm:col-span-2">
          <legend className="px-1 text-sm font-medium">Weekly availability · India Standard Time</legend>
          <p className="text-xs text-ink/55">Choose the days this doctor accepts appointments. Set working hours and add a break if needed.</p>
          <div className="grid gap-3">
            {weekdays.map((day) => {
              const windows = draft.availability.filter((item) => item.weekday === day.value);
              return <div key={day.value} className="rounded-lg bg-sand/40 p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input type="checkbox" checked={windows.length > 0} onChange={(event) => setDayAvailability(day.value, event.target.checked)} />
                  {day.label}
                </label>
                {windows.map((window, index) => <div key={`${day.value}-${index}`} className="mt-3 grid gap-3 border-t border-ink/10 pt-3 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="grid gap-1 text-xs">Starts at<input className="field" type="time" value={window.startsAt} onChange={(event) => updateAvailabilityTime(day.value, index, "startsAt", event.target.value)} /></label>
                  <label className="grid gap-1 text-xs">Ends at<input className="field" type="time" value={window.endsAt} onChange={(event) => updateAvailabilityTime(day.value, index, "endsAt", event.target.value)} /></label>
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={Boolean(window.breakStartsAt && window.breakEndsAt)} onChange={(event) => setAvailabilityBreak(day.value, index, event.target.checked)} /> Add break</label>
                  <button type="button" className="justify-self-start text-xs text-rose-700 underline" onClick={() => removeAvailabilityBlock(day.value, index)}>Remove hours</button>
                  {window.breakStartsAt && window.breakEndsAt && <>
                    <label className="grid gap-1 text-xs">Break starts<input className="field" type="time" value={window.breakStartsAt} onChange={(event) => updateAvailabilityBreakTime(day.value, index, "breakStartsAt", event.target.value)} /></label>
                    <label className="grid gap-1 text-xs">Break ends<input className="field" type="time" value={window.breakEndsAt} onChange={(event) => updateAvailabilityBreakTime(day.value, index, "breakEndsAt", event.target.value)} /></label>
                  </>}
                </div>)}
                {windows.length > 0 && <button type="button" className="mt-3 text-xs text-sage-dark underline" onClick={() => addAvailabilityBlock(day.value)}>+ Add another time block</button>}
              </div>;
            })}
          </div>
        </fieldset>
        <button className="button-primary sm:col-span-2" disabled={busy}>{busy ? "Saving…" : draft.id ? "Save doctor profile" : "Add doctor"}</button>
      </form>
      <div className="mt-6 grid gap-3">{doctors.map((doctor) => <div key={doctor.id} className="rounded-xl border border-ink/10 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-medium">{doctor.name} · {doctor.specialisation}</p><p className="text-xs text-ink/55">{doctor.isVisible ? "Visible" : "Hidden"} · position {doctor.position} · {doctor.userId ? "Doctor login assigned" : "No doctor login"}</p></div><button className="button-secondary" onClick={() => editDoctor(doctor)}>Edit / order / hide</button></div>
        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"><label className="grid gap-1 text-xs">Holiday starts (IST)<input className="field" type="datetime-local" value={holidayStarts} onChange={(event) => setHolidayStarts(event.target.value)} /></label><label className="grid gap-1 text-xs">Holiday ends (IST)<input className="field" type="datetime-local" value={holidayEnds} onChange={(event) => setHolidayEnds(event.target.value)} /></label><button className="button-secondary self-end" disabled={!holidayStarts || !holidayEnds} onClick={() => addHoliday(doctor.id)}>Add holiday</button></div>
        {doctor.timeOff.map((period) => <div key={period.id} className="mt-2 flex items-center justify-between text-xs text-ink/60"><span>{showIst(period.startsAt)} – {showIst(period.endsAt)} IST</span><button className="underline" onClick={() => removeHoliday(doctor.id, period.id)}>Remove</button></div>)}
      </div>)}</div>
    </section>
    <section className="mt-6 rounded-2xl bg-white p-5 sm:p-7"><p className="eyebrow">Policy</p><h2 className="mt-2 font-serif text-2xl">Cancellation & refunds</h2>
      <form onSubmit={savePolicy} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="grid gap-1 text-sm">Full refund if cancelled at least (hours)<input className="field" type="number" min="0" max="720" value={policy.cancelBeforeHours} onChange={(event) => setPolicy({ ...policy, cancelBeforeHours: Number(event.target.value) })} /></label>
        <label className="grid gap-1 text-sm">Refund percentage<input className="field" type="number" min="0" max="100" value={policy.refundPercent} onChange={(event) => setPolicy({ ...policy, refundPercent: Number(event.target.value) })} /></label>
        <button className="button-primary self-end">Save policy</button>
      </form>
    </section>
    <section className="mt-6 rounded-2xl bg-white p-5 sm:p-7"><div className="flex flex-wrap items-end justify-between gap-4"><div><p className="eyebrow">Bookings & payments</p><h2 className="mt-2 font-serif text-2xl">All consultations</h2></div><a className="button-secondary" href={`/api/admin/consultations?format=csv&status=${encodeURIComponent(status)}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`}>Export CSV</a></div>
      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_220px]"><input className="field" placeholder="Search patient, email, phone or doctor" value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} /><select className="field" value={status} onChange={(event) => { setPage(1); setStatus(event.target.value); }}><option value="all">All statuses</option><option value="confirmed">Confirmed</option><option value="pending_payment">Payment pending</option><option value="cancelled">Cancelled</option><option value="completed">Completed</option><option value="no_show">No-show</option></select></div>
      <div className="mt-4 flex gap-2" role="group" aria-label="Consultation display">
        <button type="button" className={view === "list" ? "button-primary" : "button-secondary"} onClick={() => setView("list")}>List</button>
        <button type="button" className={view === "calendar" ? "button-primary" : "button-secondary"} onClick={() => setView("calendar")}>Calendar</button>
      </div>
      {view === "calendar" && <div className="mt-5">
        {calendarLoading && <p className="mb-3 text-sm text-ink/55">Loading calendar…</p>}
        {calendarError && <p role="alert" className="mb-3 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{calendarError}</p>}
        {calendarMonth && <MonthCalendar month={calendarMonth} onMonthChange={setCalendarMonth} entries={calendarEntries} />}
      </div>}
      {view === "list" && !bookings.length && <p className="mt-6 rounded-xl bg-sand/50 p-5 text-sm text-ink/60">No consultations match this search.</p>}
      {view === "list" && <div className="mt-5 grid gap-4">{bookings.map((booking) => <article id={`booking-${booking.id}`} key={booking.id} className="rounded-xl border border-ink/10 p-4">
        <div className="flex flex-wrap justify-between gap-3"><div><p className="font-serif text-xl">{booking.doctorName} · {booking.patientName}</p><p className="mt-1 text-sm text-ink/60">{showIst(booking.startsAt)} IST · {booking.patientEmail} · {booking.patientPhone}</p></div><div className="text-right text-sm"><p className="font-medium">{booking.price ? formatPrice(booking.price) : "Free"}</p><p className="text-xs">{booking.status} · payment {booking.paymentStatus}</p></div></div>
        {booking.reason && <details className="mt-3"><summary className="cursor-pointer text-sm text-sage-dark">Authorised patient details</summary><p className="mt-2 whitespace-pre-wrap rounded-lg bg-sand/50 p-3 text-sm">Reason: {booking.reason}{booking.notes ? `\nDoctor notes: ${booking.notes}` : ""}</p></details>}
        <p className="mt-2 break-all text-xs text-ink/55">Payment: {booking.paymentRecordStatus || "not required"} · {booking.providerPaymentId || booking.providerOrderId || "No gateway payment"}</p>
        {!!booking.refunds?.length && <div className="mt-2 space-y-1 text-xs text-ink/60">{booking.refunds.map((refund) => <p key={refund.id}>Refund {formatPrice(refund.amount)} · {refund.status} · {refund.providerRefundId || "Gateway processing"}</p>)}</div>}
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <label className="grid gap-1 text-xs">New date & time (IST)<input className="field" type="datetime-local" id={`reschedule-${booking.id}`} defaultValue={asLocalInput(booking.startsAt)} /></label>
          <label className="grid gap-1 text-xs">Meeting link<input className="field" type="url" id={`meeting-${booking.id}`} defaultValue={booking.meetingUrl || ""} placeholder="https://…" /></label>
          <div className="flex flex-wrap items-end gap-2">
            {booking.status === "confirmed" && <button className="button-secondary" disabled={busy} onClick={() => changeBooking(booking.id, "reschedule", (document.getElementById(`reschedule-${booking.id}`) as HTMLInputElement).value)}>Reschedule</button>}
            <button className="button-secondary" disabled={busy} onClick={() => changeBooking(booking.id, "meeting_link", (document.getElementById(`meeting-${booking.id}`) as HTMLInputElement).value)}>Save link</button>
            {booking.status === "confirmed" && <button className="button-secondary" disabled={busy} onClick={() => changeBooking(booking.id, "completed")}>Complete</button>}
            {booking.status === "confirmed" && <button className="button-secondary" disabled={busy} onClick={() => changeBooking(booking.id, "no_show")}>No-show</button>}
            {booking.status === "confirmed" && <button className="button-secondary" disabled={busy} onClick={() => changeBooking(booking.id, "cancel")}>Cancel</button>}
            {booking.paymentRecordStatus && booking.providerPaymentId && booking.paymentRecordStatus === "paid" && <button className="button-secondary" disabled={busy} onClick={() => changeBooking(booking.id, "refund")}>Refund</button>}
          </div>
        </div>
      </article>)}</div>}
      {view === "list" && <div className="mt-5 flex items-center justify-between"><button className="button-secondary" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><span className="text-sm text-ink/55">Page {page}</span><button className="button-secondary" disabled={!hasMore} onClick={() => setPage((value) => value + 1)}>Next</button></div>}
    </section>
  </div>;
}
