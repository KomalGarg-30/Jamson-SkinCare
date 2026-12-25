"use client";

import Script from "next/script";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, Clock3, Stethoscope } from "lucide-react";
import { useToast } from "@/components/toast-provider";
import { calendarMonthGrid, calendarMonthLabel, shiftCalendarMonth } from "@/components/month-calendar";
import { formatPrice } from "@/lib/utils";

type Doctor = {
  id: string; slug: string; name: string; photoUrl: string | null; qualification: string;
  specialisation: string; experienceYears: number; languages: string[]; description: string;
  isFree: boolean; price: number; durationMinutes: number;
};
type Booking = {
  id: string; doctorId: string; doctorSlug: string; doctorName: string; doctorPhoto: string | null;
  specialisation: string; startsAt: string; endsAt: string; price: number; status: string;
  paymentStatus: string; meetingUrl: string | null; reason: string;
  holdExpiresAt: string | null;
};
type AvailabilityDay = { date: string; slotCount: number };
type RazorpayOptions = {
  key: string; amount: number; currency: string; name: string; description: string; order_id: string;
  handler: (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => void;
  modal: { ondismiss: () => void };
  prefill?: { name?: string; email?: string; contact?: string };
};
declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => {
      open: () => void;
      on: (event: string, handler: (response: { error?: { description?: string } }) => void) => void;
    };
  }
}

function localDate(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(value);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

function displayDate(value: string) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

export function DoctorDirectory() {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [query, setQuery] = useState("");
  const [speciality, setSpeciality] = useState("all");
  const [fee, setFee] = useState("all");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetch(`/api/doctors${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`)
        .then(async (response) => {
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Couldn't load doctors.");
          setDoctors(result.doctors);
          setError("");
        })
        .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Couldn't load doctors."))
        .finally(() => setLoaded(true));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query]);
  const specialities = useMemo(() => [...new Set(doctors.map((doctor) => doctor.specialisation))].sort(), [doctors]);
  const visible = doctors.filter((doctor) =>
    (speciality === "all" || doctor.specialisation === speciality) &&
    (fee === "all" || (fee === "free" ? doctor.isFree : !doctor.isFree)));
  return <section className="container-page py-12 md:py-16">
    <p className="eyebrow">Personal care, expert guidance</p>
    <h1 className="mt-3 font-serif text-4xl sm:text-5xl">Consult a doctor</h1>
    <p className="mt-4 max-w-2xl leading-7 text-ink/65">Choose a verified clinician and book a private online consultation at a time that works for you.</p>
    <div className="mt-8 grid gap-3 sm:grid-cols-[1fr_260px]">
      <label className="sr-only" htmlFor="doctor-search">Search doctors</label>
      <input id="doctor-search" className="field" placeholder="Search by name or specialisation" value={query} onChange={(event) => setQuery(event.target.value)} />
      <label className="sr-only" htmlFor="doctor-speciality">Filter by specialisation</label>
      <select id="doctor-speciality" className="field" value={speciality} onChange={(event) => setSpeciality(event.target.value)}>
        <option value="all">All specialisations</option>{specialities.map((item) => <option key={item}>{item}</option>)}
      </select>
      <label className="sr-only" htmlFor="doctor-fee">Filter by consultation fee</label>
      <select id="doctor-fee" className="field sm:col-span-2" value={fee} onChange={(event) => setFee(event.target.value)}><option value="all">All consultation fees</option><option value="free">Free</option><option value="paid">Paid</option></select>
    </div>
    {error && <p role="alert" className="mt-6 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
    {!loaded && <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{[1, 2, 3].map((item) => <div key={item} className="h-80 animate-pulse rounded-2xl bg-sand" />)}</div>}
    {loaded && !error && !visible.length && <div className="mt-8 rounded-2xl bg-white p-10 text-center"><Stethoscope className="mx-auto text-sage-dark" /><p className="mt-4 font-serif text-2xl">No doctors found</p><p className="mt-2 text-sm text-ink/60">Try a different name or specialisation.</p></div>}
    {visible.length > 0 && <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{visible.map((doctor) => <article key={doctor.id} className="overflow-hidden rounded-2xl bg-white">
      <Link href={`/doctors/${doctor.slug}`} className="block">
        <img src={doctor.photoUrl || "/images/skin-care.svg"} alt="" className="aspect-[4/3] w-full object-cover" />
        <div className="p-5">
          <p className="eyebrow">{doctor.specialisation}</p><h2 className="mt-2 font-serif text-2xl">{doctor.name}</h2>
          <p className="mt-1 text-sm text-ink/65">{doctor.qualification}</p>
          <p className="mt-3 line-clamp-2 text-sm leading-6 text-ink/60">{doctor.description}</p>
          <div className="mt-4 flex flex-wrap gap-2 text-xs text-ink/60"><span>{doctor.experienceYears} years’ experience</span><span>·</span><span>{doctor.languages.join(", ")}</span></div>
          <div className="mt-5 flex items-center justify-between border-t border-ink/10 pt-4"><strong>{doctor.isFree ? "Free" : formatPrice(doctor.price)}</strong><span className="text-sm text-sage-dark underline">View profile</span></div>
        </div>
      </Link>
    </article>)}</div>}
  </section>;
}

export function DoctorProfileBooking({ slug }: { slug: string }) {
  const [doctor, setDoctor] = useState<Doctor & { registrationNumber: string; registrationCouncil: string } | null>(null);
  const [date, setDate] = useState(localDate(new Date()));
  const [month, setMonth] = useState(localDate(new Date()).slice(0, 7));
  const [calendarDays, setCalendarDays] = useState<AvailabilityDay[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [slots, setSlots] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [reason, setReason] = useState("");
  const [consent, setConsent] = useState(false);
  const [policy, setPolicy] = useState({ cancelBeforeHours: 24, refundPercent: 100 });
  const [loading, setLoading] = useState(true);
  const [scriptLoaded, setScriptLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const toast = useToast();
  useEffect(() => {
    fetch(`/api/doctors/${encodeURIComponent(slug)}`).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Doctor profile could not be loaded.");
      setDoctor(result.doctor);
    }).catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "Doctor profile could not be loaded."))
      .finally(() => setLoading(false));
    fetch("/api/auth/me").then((response) => response.json()).then((result) => {
      if (result.user) setName(result.user.name || "");
      if (result.user?.email) setEmail(result.user.email);
    }).catch(() => undefined);
    fetch("/api/consultation-policy").then((response) => response.ok ? response.json() : null)
      .then((result) => { if (result) setPolicy(result); }).catch(() => undefined);
  }, [slug]);
  useEffect(() => {
    if (!doctor) return;
    setSelected("");
    if (!date) {
      setSlots([]);
      return;
    }
    fetch(`/api/doctors/${doctor.id}/slots?date=${encodeURIComponent(date)}`).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Slots could not be loaded.");
      setSlots(result.slots);
      setError("");
    }).catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "Slots could not be loaded."));
  }, [doctor, date]);
  useEffect(() => {
    if (!doctor) return;
    const controller = new AbortController();
    setCalendarLoading(true);
    fetch(`/api/doctors/${doctor.id}/calendar?month=${encodeURIComponent(month)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Available dates could not be loaded.");
        setCalendarDays(result.days);
      })
      .catch((failure: unknown) => {
        if (failure instanceof DOMException && failure.name === "AbortError") return;
        setError(failure instanceof Error ? failure.message : "Available dates could not be loaded.");
      })
      .finally(() => { if (!controller.signal.aborted) setCalendarLoading(false); });
    return () => controller.abort();
  }, [doctor, month]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!doctor || !selected || !consent) return;
    const visitReason = reason.trim();
    if (visitReason.length < 3) {
      setError("Please describe your reason in at least 3 characters.");
      return;
    }
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/consultations", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ doctorId: doctor.id, startsAt: selected, name, phone, reason: visitReason, consent }),
      });
      const result = await response.json();
      if (response.status === 401) {
        router.push(`/login?next=${encodeURIComponent(`/doctors/${slug}`)}`);
        return;
      }
      if (!response.ok) throw new Error(result.error || "Booking could not be created.");
      if (result.status === "confirmed") {
        toast("Your free consultation is confirmed.");
        router.push("/consultations");
        return;
      }
      if (!window.Razorpay || !result.razorpayOrderId || !result.publicKeyId) {
        throw new Error("Secure payment is not available right now. The slot is held for up to 10 minutes.");
      }
      const gateway = new window.Razorpay({
        key: result.publicKeyId, amount: result.amount, currency: result.currency,
        name: "Decotrin", description: `Consultation with ${doctor.name}`,
        order_id: result.razorpayOrderId, prefill: { name, email, contact: phone },
        handler: async (payment) => {
          try {
            const verification = await fetch("/api/consultations/verify-payment", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ bookingId: result.bookingId, ...payment }),
            });
            const verified = await verification.json();
            if (!verification.ok) throw new Error(verified.error || "Payment verification failed.");
            if (verified.refunded) setError("The payment completed after the slot hold expired. A refund has been requested.");
            else {
              toast("Payment verified. Your consultation is confirmed.");
              router.push("/consultations");
            }
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : "Payment verification failed. Check My Consultations before retrying.");
          } finally {
            setBusy(false);
          }
        },
        modal: { ondismiss: () => { setBusy(false); setError("Payment window closed. Your slot is held for up to 10 minutes."); } },
      });
      gateway.on("payment.failed", (failure) => {
        setBusy(false);
        setError(`Payment failed: ${failure.error?.description || "Your slot is held for up to 10 minutes."}`);
      });
      gateway.open();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Booking could not be created.");
      setBusy(false);
    }
  }

  if (loading) return <div className="container-page animate-pulse py-16"><div className="h-8 w-64 rounded bg-sand" /></div>;
  if (!doctor) return <div className="container-page py-16"><p role="alert" className="rounded-xl bg-rose-50 p-5 text-rose-800">{error || "Doctor profile not found."}</p></div>;
  const calendarGrid = calendarMonthGrid(month);
  const slotCounts = new Map(calendarDays.map((day) => [day.date, day.slotCount]));
  const currentMonth = localDate(new Date()).slice(0, 7);
  return <section className="container-page py-12 md:py-16">
    {!doctor.isFree && <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" onLoad={() => setScriptLoaded(true)} onError={() => setError("Secure payment could not load. Please try again later.")} />}
    <div className="grid gap-8 lg:grid-cols-[.8fr_1.2fr]">
      <article className="self-start overflow-hidden rounded-2xl bg-white">
        <img src={doctor.photoUrl || "/images/skin-care.svg"} alt="" className="aspect-[4/3] w-full object-cover" />
        <div className="p-6"><p className="eyebrow">{doctor.specialisation}</p><h1 className="mt-2 font-serif text-3xl">{doctor.name}</h1>
          <p className="mt-2 leading-6 text-ink/70">{doctor.qualification}</p>
          <div className="mt-4 grid gap-2 text-sm text-ink/65"><p>{doctor.experienceYears} years’ experience</p><p>Registration: {doctor.registrationNumber} · {doctor.registrationCouncil}</p><p>Languages: {doctor.languages.join(", ")}</p></div>
          <p className="mt-5 leading-7 text-ink/70">{doctor.description}</p>
          <p className="mt-6 border-t border-ink/10 pt-5 font-medium">{doctor.isFree ? "Free consultation" : formatPrice(doctor.price)} · {doctor.durationMinutes} minutes</p>
        </div>
      </article>
      <form onSubmit={submit} className="rounded-2xl bg-white p-6 sm:p-8">
        <p className="eyebrow">Your appointment</p><h2 className="mt-2 font-serif text-3xl">Choose a date & time</h2>
        <div className="mt-6 rounded-xl border border-ink/10 p-4">
          <div className="flex items-center justify-between gap-3">
            <button type="button" className="button-secondary" aria-label="Previous month" disabled={month <= currentMonth}
              onClick={() => { setMonth(shiftCalendarMonth(month, -1)); setDate(""); }}>←</button>
            <h3 className="font-serif text-lg">{calendarMonthLabel(month)} <span className="font-sans text-xs text-ink/50">IST</span></h3>
            <button type="button" className="button-secondary" aria-label="Next month"
              onClick={() => { setMonth(shiftCalendarMonth(month, 1)); setDate(""); }}>→</button>
          </div>
          <div className="mt-3 grid grid-cols-7 gap-1 text-center text-xs text-ink/55">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span key={day} className="py-2">{day}</span>)}
            {calendarGrid.blanks.map((blank) => <span key={blank} aria-hidden="true" />)}
            {calendarGrid.dates.map((day) => {
              const count = slotCounts.get(day) || 0;
              const selectedDate = date === day;
              return <button key={day} type="button" disabled={calendarLoading || count === 0}
                aria-label={`${day}, ${count} available slots`} aria-pressed={selectedDate}
                onClick={() => setDate(day)}
                className={`min-h-12 rounded-lg border px-1 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-35 ${selectedDate ? "border-sage bg-sage/15 font-semibold" : count ? "border-transparent hover:border-sage" : "border-transparent"}`}>
                <span>{Number(day.slice(-2))}</span>{count > 0 && <span className="mt-0.5 block text-[9px] text-sage-dark">{count} slots</span>}
              </button>;
            })}
          </div>
          {calendarLoading && <p className="mt-2 text-xs text-ink/50">Checking available dates…</p>}
        </div>
        <div className="mt-5"><p className="text-sm font-medium">Available times · India Standard Time{date ? ` · ${date}` : ""}</p>
          {!date && <p className="mt-3 rounded-xl bg-sand/60 p-4 text-sm text-ink/60">Choose a highlighted date to see open times.</p>}
          {date && (slots.length ? <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">{slots.map((slot) => <button key={slot} type="button" onClick={() => setSelected(slot)} className={`min-h-11 rounded-xl border text-sm ${selected === slot ? "border-sage bg-sage/10 text-sage-dark" : "border-ink/15 hover:border-sage"}`}>{new Intl.DateTimeFormat("en-IN", { timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(slot))}</button>)}</div>
            : <p className="mt-3 rounded-xl bg-sand/60 p-4 text-sm text-ink/60">No open times for this date. Try another date.</p>)}
        </div>
        <div className="mt-7 grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2 text-sm font-medium">Your name<input className="field" value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={120} /></label>
          <label className="grid gap-2 text-sm font-medium">Verified email<input className="field bg-sand/50" value={email} readOnly placeholder="Sign in to load your verified email" /></label>
          <label className="grid gap-2 text-sm font-medium sm:col-span-2">Phone<input className="field" type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} required minLength={8} maxLength={20} autoComplete="tel" /></label>
          <label className="grid gap-2 text-sm font-medium sm:col-span-2">Reason for visit<textarea className="field min-h-28 resize-y" value={reason} onChange={(event) => setReason(event.target.value)} required minLength={3} maxLength={2000} aria-describedby="consultation-reason-help" /><span id="consultation-reason-help" className="text-xs font-normal text-ink/55">Please enter at least 3 characters.</span></label>
        </div>
        <label className="mt-5 flex items-start gap-3 text-sm leading-6 text-ink/70"><input className="mt-1" type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} required /><span>I consent to this online consultation and the secure processing of the information I provide for this appointment.</span></label>
        <p className="mt-3 text-xs leading-5 text-ink/55">Cancellation: cancel at least {policy.cancelBeforeHours} hours before the appointment for up to {policy.refundPercent}% refund. Later cancellations may not be refundable.</p>
        <div className="mt-6 flex items-center gap-2 rounded-xl bg-sand/60 p-4 text-sm text-ink/70"><CalendarDays size={18} /><span>{selected ? displayDate(selected) : "Select an available time above"} · <Clock3 size={15} className="inline" /> {doctor.durationMinutes} min</span></div>
        {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
        <button className="button-primary mt-6 w-full" disabled={busy || !selected || !consent || (!doctor.isFree && !scriptLoaded)}>{busy ? "Preparing your booking…" : doctor.isFree ? "Confirm free consultation" : `Pay ${formatPrice(doctor.price)} & confirm`}</button>
        <p className="mt-3 text-xs leading-5 text-ink/50">Your email must be verified and you must be signed in. Your reason for visit is encrypted and shared only with authorised care staff.</p>
      </form>
    </div>
  </section>;
}

export function MyConsultations() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [now, setNow] = useState(0);
  const [paymentScriptLoaded, setPaymentScriptLoaded] = useState(false);
  const [reschedulingId, setReschedulingId] = useState("");
  const [rescheduleDate, setRescheduleDate] = useState(localDate(new Date()));
  const [rescheduleSlots, setRescheduleSlots] = useState<string[]>([]);
  const [rescheduleSlot, setRescheduleSlot] = useState("");
  const router = useRouter();
  const toast = useToast();
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/consultations");
      const result = await response.json();
      if (response.status === 401) { router.push(`/login?next=${encodeURIComponent("/consultations")}`); return; }
      if (!response.ok) throw new Error(result.error || "Consultations could not be loaded.");
      setBookings(result.consultations);
      setNow(Date.now());
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Consultations could not be loaded.");
    } finally { setLoading(false); }
  }, [router]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const booking = bookings.find((item) => item.id === reschedulingId);
    if (!booking) return;
    setRescheduleSlot("");
    fetch(`/api/doctors/${booking.doctorId}/slots?date=${encodeURIComponent(rescheduleDate)}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Available times could not be loaded.");
        setRescheduleSlots(result.slots);
      })
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "Available times could not be loaded."));
  }, [bookings, reschedulingId, rescheduleDate]);
  async function cancel(bookingId: string) {
    if (!window.confirm("Cancel this consultation? Refund eligibility follows the cancellation policy.")) return;
    setBusyId(bookingId);
    const response = await fetch(`/api/consultations/${bookingId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel" }),
    });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Cancellation failed.");
    else { toast(result.refundStatus === "pending" ? "Consultation cancelled; refund requested." : "Consultation cancelled."); await load(); }
    setBusyId("");
  }
  async function reschedule(bookingId: string) {
    if (!rescheduleSlot) return;
    setBusyId(bookingId);
    const response = await fetch(`/api/consultations/${bookingId}`, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "reschedule", startsAt: rescheduleSlot }),
    });
    const result = await response.json();
    if (!response.ok) setError(result.error || "Rescheduling failed.");
    else {
      setReschedulingId("");
      toast("Consultation rescheduled.");
      await load();
    }
    setBusyId("");
  }
  async function retryPayment(booking: Booking) {
    if (!window.Razorpay || !paymentScriptLoaded) return;
    setBusyId(booking.id); setError("");
    try {
      const response = await fetch(`/api/consultations/${booking.id}/retry-payment`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Payment could not be retried.");
      const gateway = new window.Razorpay({
        key: result.publicKeyId, amount: result.amount, currency: result.currency,
        name: "Decotrin", description: `Consultation with ${booking.doctorName}`,
        order_id: result.razorpayOrderId,
        handler: async (payment) => {
          try {
            const verify = await fetch("/api/consultations/verify-payment", {
              method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ bookingId: booking.id, ...payment }),
            });
            const verified = await verify.json();
            if (!verify.ok) throw new Error(verified.error || "Payment verification failed.");
            if (verified.refunded) setError("The payment completed after the slot hold expired. A refund has been requested.");
            else { toast("Payment verified. Your consultation is confirmed."); await load(); }
          } catch (reason) { setError(reason instanceof Error ? reason.message : "Payment verification failed."); }
          finally { setBusyId(""); }
        },
        modal: { ondismiss: () => setBusyId("") },
      });
      gateway.on("payment.failed", (failure) => {
        setError(`Payment failed: ${failure.error?.description || "Your appointment remains held while payment is retried."}`);
        setBusyId("");
      });
      gateway.open();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Payment could not be retried.");
      setBusyId("");
    }
  }
  if (loading) return <div className="container-page animate-pulse py-16"><div className="h-12 w-72 rounded bg-sand" /></div>;
  const upcoming = bookings.filter((item) => item.status === "confirmed" || item.status === "pending_payment");
  const past = bookings.filter((item) => !upcoming.includes(item));
  return <section className="container-page py-12 md:py-16">
    {upcoming.some((item) => item.status === "pending_payment") && <Script src="https://checkout.razorpay.com/v1/checkout.js" strategy="afterInteractive" onLoad={() => setPaymentScriptLoaded(true)} onError={() => setError("Secure payment could not load. Please refresh to retry.")} />}
    <p className="eyebrow">Your care, in one place</p><h1 className="mt-3 font-serif text-4xl">My consultations</h1>
    {error && <p role="alert" className="mt-5 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
    {!bookings.length && !error && <div className="mt-8 rounded-2xl bg-white p-10 text-center"><Stethoscope className="mx-auto text-sage-dark" /><h2 className="mt-4 font-serif text-2xl">No consultations yet</h2><p className="mt-2 text-sm text-ink/60">Browse doctors and book a time that suits you.</p><Link className="button-primary mt-5" href="/doctors">Find a doctor</Link></div>}
    {upcoming.length > 0 && <><h2 className="mt-8 font-serif text-2xl">Upcoming</h2><div className="mt-4 grid gap-4">{upcoming.map((booking) => <article key={booking.id} className="grid gap-5 rounded-2xl bg-white p-5 sm:grid-cols-[1fr_auto] sm:items-center">
      <div><p className="text-xs uppercase tracking-wide text-sage-dark">{booking.status.replace("_", " ")}</p><h3 className="mt-1 font-serif text-2xl">{booking.doctorName}</h3><p className="text-sm text-ink/60">{booking.specialisation} · {displayDate(booking.startsAt)} IST</p><p className="mt-2 text-sm font-medium">{booking.price === 0 ? "Free" : formatPrice(booking.price)}</p>
        {booking.status === "pending_payment" && <p className="mt-2 text-sm text-amber-700">{booking.holdExpiresAt && new Date(booking.holdExpiresAt).getTime() > now ? "Payment is awaiting verification. The slot is held for up to 10 minutes." : "The payment hold expired and the slot has been released."}</p>}
      </div>
      <div className="flex flex-wrap gap-2">{booking.status === "confirmed" && booking.meetingUrl && <a className="button-primary" href={booking.meetingUrl} target="_blank" rel="noreferrer">Join</a>}
        {booking.status === "pending_payment" && booking.holdExpiresAt && new Date(booking.holdExpiresAt).getTime() > now && <button className="button-primary" disabled={busyId === booking.id || !paymentScriptLoaded} onClick={() => retryPayment(booking)}>{busyId === booking.id ? "Opening payment…" : "Retry payment"}</button>}
        {booking.status === "confirmed" && <button className="button-secondary" onClick={() => { setReschedulingId(reschedulingId === booking.id ? "" : booking.id); setRescheduleDate(localDate(new Date())); }}>Reschedule</button>}
        {(booking.status === "confirmed" || booking.status === "pending_payment") && <button className="button-secondary" disabled={busyId === booking.id} onClick={() => cancel(booking.id)}>Cancel</button>}
      </div>
      {reschedulingId === booking.id && <div className="sm:col-span-2 rounded-xl border border-ink/10 p-4">
        <label className="grid gap-2 text-sm">Choose another date<input className="field" type="date" min={localDate(new Date())} value={rescheduleDate} onChange={(event) => setRescheduleDate(event.target.value)} /></label>
        <div className="mt-3 flex flex-wrap gap-2">{rescheduleSlots.map((slot) => <button key={slot} type="button" className={`rounded-lg border px-3 py-2 text-sm ${rescheduleSlot === slot ? "border-sage bg-sage/10" : "border-ink/15"}`} onClick={() => setRescheduleSlot(slot)}>{displayDate(slot)}</button>)}</div>
        {!rescheduleSlots.length && <p className="mt-2 text-sm text-ink/60">No open times for this date.</p>}
        <button className="button-primary mt-4" disabled={!rescheduleSlot || busyId === booking.id} onClick={() => reschedule(booking.id)}>Confirm new time</button>
      </div>}
    </article>)}</div></>}
    {past.length > 0 && <><h2 className="mt-10 font-serif text-2xl">Past & cancelled</h2><div className="mt-4 grid gap-3">{past.map((booking) => <article key={booking.id} className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-white p-5"><div><h3 className="font-medium">{booking.doctorName}</h3><p className="mt-1 text-sm text-ink/60">{displayDate(booking.startsAt)} · {booking.status.replace("_", " ")}</p></div></article>)}</div></>}
  </section>;
}
