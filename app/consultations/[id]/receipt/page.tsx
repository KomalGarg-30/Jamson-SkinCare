import { and, eq } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { consultationBookings, consultationPayments, doctors } from "@/db/schema";
import { PrintButton } from "@/components/print-button";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { formatPrice } from "@/lib/utils";

export const dynamic = "force-dynamic";

function dateLabel(value: Date) {
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "long", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(value);
}

export default async function ConsultationReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let user;
  try { user = await requireUser(); }
  catch { redirect(`/login?next=${encodeURIComponent(`/consultations/${id}/receipt`)}`); }
  if (user.role !== "user") notFound();
  const [receipt] = await db.select({
    bookingId: consultationBookings.id, startsAt: consultationBookings.startsAt,
    price: consultationBookings.price, status: consultationBookings.status,
    paymentStatus: consultationBookings.paymentStatus, doctorName: doctors.name,
    specialisation: doctors.specialisation, paymentId: consultationPayments.providerPaymentId,
    amount: consultationPayments.amount, refundedAmount: consultationPayments.refundedAmount,
    paymentRecordStatus: consultationPayments.status, createdAt: consultationBookings.createdAt,
  }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
    .leftJoin(consultationPayments, eq(consultationPayments.bookingId, consultationBookings.id))
    .where(and(eq(consultationBookings.id, id), eq(consultationBookings.patientId, user.id))).limit(1);
  if (!receipt) notFound();
  return <section className="container-page py-12 md:py-16">
    <article className="mx-auto max-w-2xl rounded-2xl bg-white p-7 sm:p-10 print:shadow-none">
      <p className="eyebrow">Decotrin · consultation receipt</p>
      <h1 className="mt-3 font-serif text-3xl">Appointment receipt</h1>
      <p className="mt-2 text-sm text-ink/60">Receipt reference: {receipt.bookingId}</p>
      <div className="mt-7 grid gap-4 border-y border-ink/10 py-6 sm:grid-cols-2">
        <div><p className="text-xs uppercase tracking-wide text-ink/50">Doctor</p><p className="mt-1 font-medium">{receipt.doctorName}</p><p className="text-sm text-ink/60">{receipt.specialisation}</p></div>
        <div><p className="text-xs uppercase tracking-wide text-ink/50">Appointment</p><p className="mt-1 font-medium">{dateLabel(receipt.startsAt)} IST</p></div>
        <div><p className="text-xs uppercase tracking-wide text-ink/50">Booking status</p><p className="mt-1 capitalize">{receipt.status.replace("_", " ")}</p></div>
        <div><p className="text-xs uppercase tracking-wide text-ink/50">Payment</p><p className="mt-1 capitalize">{receipt.paymentRecordStatus || receipt.paymentStatus}</p></div>
        {receipt.paymentId && <div><p className="text-xs uppercase tracking-wide text-ink/50">Payment reference</p><p className="mt-1 break-all font-mono text-xs">{receipt.paymentId}</p></div>}
      </div>
      <div className="flex items-center justify-between py-5"><span className="font-medium">Consultation fee</span><strong>{receipt.price === 0 ? "Free" : formatPrice(receipt.price)}</strong></div>
      {receipt.refundedAmount ? <div className="flex justify-between border-t border-ink/10 py-4 text-sm"><span>Refunded</span><span>{formatPrice(receipt.refundedAmount)}</span></div> : null}
      <div className="mt-4 flex flex-wrap gap-3"><PrintButton /><a className="button-secondary print:hidden" href="/consultations">My consultations</a></div>
      <p className="mt-6 text-xs leading-5 text-ink/50">This receipt contains appointment and payment information only. For support, contact Decotrin through the store support channel.</p>
    </article>
  </section>;
}
