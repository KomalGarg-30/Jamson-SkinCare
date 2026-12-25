"use client";

import { useMemo, useState } from "react";

export type ConsultationCalendarEntry = {
  id: string;
  startsAt: string;
  endsAt: string;
  title: string;
  detail: string;
  status: string;
};

function dateKey(value: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
}

export function calendarMonthLabel(month: string) {
  return new Intl.DateTimeFormat("en-IN", {
    month: "long", year: "numeric", timeZone: "Asia/Kolkata",
  }).format(new Date(`${month}-01T12:00:00+05:30`));
}

export function shiftCalendarMonth(month: string, offset: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
}

export function calendarMonthGrid(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const offset = new Date(`${month}-01T12:00:00+05:30`).getUTCDay();
  return {
    blanks: Array.from({ length: offset }, (_, index) => `blank-${index}`),
    dates: Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`),
  };
}

function displayTime(value: string) {
  return new Intl.DateTimeFormat("en-IN", {
    timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(new Date(value));
}

export function MonthCalendar({
  month, onMonthChange, entries, emptyLabel = "No consultations on this day.",
}: {
  month: string;
  onMonthChange: (month: string) => void;
  entries: ConsultationCalendarEntry[];
  emptyLabel?: string;
}) {
  const [selectedDate, setSelectedDate] = useState("");
  const days = useMemo(() => calendarMonthGrid(month), [month]);
  const entriesByDate = useMemo(() => {
    const map = new Map<string, ConsultationCalendarEntry[]>();
    for (const entry of entries) {
      const key = dateKey(entry.startsAt);
      const dayEntries = map.get(key) || [];
      dayEntries.push(entry);
      map.set(key, dayEntries);
    }
    return map;
  }, [entries]);
  const activeDate = selectedDate.startsWith(month) ? selectedDate : `${month}-01`;
  const activeEntries = entriesByDate.get(activeDate) || [];

  return <section className="rounded-2xl border border-ink/10 bg-white p-4 sm:p-6" aria-label="Consultations calendar">
    <div className="flex items-center justify-between gap-3">
      <button type="button" className="button-secondary" aria-label="Previous month" onClick={() => onMonthChange(shiftCalendarMonth(month, -1))}>←</button>
      <h3 className="font-serif text-xl">{calendarMonthLabel(month)} <span className="font-sans text-xs text-ink/50">IST</span></h3>
      <button type="button" className="button-secondary" aria-label="Next month" onClick={() => onMonthChange(shiftCalendarMonth(month, 1))}>→</button>
    </div>
    <div className="mt-4 grid grid-cols-7 gap-1 text-center text-xs text-ink/55">
      {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span key={day} className="py-2">{day}</span>)}
      {days.blanks.map((blank) => <span key={blank} aria-hidden="true" />)}
      {days.dates.map((date) => {
        const count = entriesByDate.get(date)?.length || 0;
        const selected = date === activeDate;
        return <button key={date} type="button" aria-pressed={selected} onClick={() => setSelectedDate(date)}
          className={`min-h-14 rounded-lg border px-1 py-2 text-sm ${selected ? "border-sage bg-sage/15 font-semibold" : "border-transparent hover:border-ink/15"}`}>
          <span>{Number(date.slice(-2))}</span>
          {count > 0 && <span className="mt-1 block text-[10px] text-sage-dark">{count} appt{count === 1 ? "" : "s"}</span>}
        </button>;
      })}
    </div>
    <div className="mt-5 border-t border-ink/10 pt-4">
      <h4 className="font-medium">{new Intl.DateTimeFormat("en-IN", {
        dateStyle: "full", timeZone: "Asia/Kolkata",
      }).format(new Date(`${activeDate}T12:00:00+05:30`))}</h4>
      {!activeEntries.length && <p className="mt-3 rounded-xl bg-sand/50 p-4 text-sm text-ink/60">{emptyLabel}</p>}
      <div className="mt-3 grid gap-2">
        {activeEntries.map((entry) => <article key={entry.id} className="rounded-xl bg-sand/50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">{displayTime(entry.startsAt)}–{displayTime(entry.endsAt)} · {entry.title}</p>
            <span className="rounded-full bg-white px-2 py-1 text-xs capitalize">{entry.status.replaceAll("_", " ")}</span>
          </div>
          <p className="mt-1 text-sm text-ink/60">{entry.detail}</p>
        </article>)}
      </div>
    </div>
  </section>;
}
