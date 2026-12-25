import { and, desc, eq, ilike, inArray, lt, or, type SQL } from "drizzle-orm";
import { NextResponse } from "next/server";
import { consultationBookings, consultationPayments, consultationRefunds, doctors } from "@/db/schema";
import { errorResponse } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { decryptPrivateValue } from "@/lib/consultations";
import { db } from "@/lib/db";

function csvCell(value: unknown) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: Request) {
  try {
    await requireAdmin();
    const params = new URL(request.url).searchParams;
    const query = params.get("q")?.trim();
    const status = params.get("status");
    const page = Math.max(1, Math.min(10000, Number(params.get("page") || 1)));
    const pageSize = 50;
    const filters: (SQL | undefined)[] = [
      status && status !== "all" ? eq(consultationBookings.status, status) : undefined,
      query ? or(
        ilike(consultationBookings.patientName, `%${query}%`),
        ilike(consultationBookings.patientEmail, `%${query}%`),
        ilike(consultationBookings.patientPhone, `%${query}%`),
        ilike(doctors.name, `%${query}%`),
      ) : undefined,
    ];
    if (params.get("format") === "csv") {
      const encoder = new TextEncoder();
      const columns = ["bookingId", "doctor", "patientName", "patientEmail", "patientPhone", "startsAt", "endsAt", "amountPaise", "bookingStatus", "paymentStatus", "providerOrderId", "providerPaymentId", "paymentRecordStatus", "refundAmountPaise", "refunds"];
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            controller.enqueue(encoder.encode(`${columns.join(",")}\r\n`));
            let cursor: { startsAt: Date; id: string } | null = null;
            while (true) {
              const cursorFilter: SQL | undefined = cursor ? or(
                lt(consultationBookings.startsAt, cursor.startsAt),
                and(eq(consultationBookings.startsAt, cursor.startsAt), lt(consultationBookings.id, cursor.id)),
              ) : undefined;
              const batch = await db.select({
                id: consultationBookings.id, doctorName: doctors.name,
                patientName: consultationBookings.patientName, patientEmail: consultationBookings.patientEmail,
                patientPhone: consultationBookings.patientPhone, startsAt: consultationBookings.startsAt,
                endsAt: consultationBookings.endsAt, price: consultationBookings.price,
                status: consultationBookings.status, paymentStatus: consultationBookings.paymentStatus,
                paymentId: consultationPayments.id,
                providerOrderId: consultationPayments.providerOrderId,
                providerPaymentId: consultationPayments.providerPaymentId,
                paymentRecordStatus: consultationPayments.status,
                refundedAmount: consultationPayments.refundedAmount,
              }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
                .leftJoin(consultationPayments, eq(consultationPayments.bookingId, consultationBookings.id))
                .where(and(...filters, cursorFilter))
                .orderBy(desc(consultationBookings.startsAt), desc(consultationBookings.id))
                .limit(500);
              if (!batch.length) break;
              const paymentIds = batch.flatMap((row) => row.paymentId ? [row.paymentId] : []);
              const refundRows = paymentIds.length ? await db.select({
                paymentId: consultationRefunds.paymentId, refundId: consultationRefunds.id,
                providerRefundId: consultationRefunds.providerRefundId, amount: consultationRefunds.amount,
                status: consultationRefunds.status,
              }).from(consultationRefunds).where(inArray(consultationRefunds.paymentId, paymentIds)) : [];
              const refundsByPayment = new Map<string, typeof refundRows>();
              for (const refund of refundRows) {
                const list = refundsByPayment.get(refund.paymentId) || [];
                list.push(refund);
                refundsByPayment.set(refund.paymentId, list);
              }
              const lines = batch.map((row) => [
                row.id, row.doctorName, row.patientName, row.patientEmail, row.patientPhone,
                row.startsAt.toISOString(), row.endsAt.toISOString(), row.price, row.status,
                row.paymentStatus, row.providerOrderId, row.providerPaymentId,
                row.paymentRecordStatus, row.refundedAmount ?? 0,
                JSON.stringify(refundsByPayment.get(row.paymentId || "") || []),
              ].map(csvCell).join(","));
              controller.enqueue(encoder.encode(`${lines.join("\r\n")}\r\n`));
              const last: (typeof batch)[number] = batch[batch.length - 1];
              cursor = { startsAt: last.startsAt, id: last.id };
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="consultations.csv"',
          "cache-control": "private, no-store",
        },
      });
    }

    const rows = await db.select({
      id: consultationBookings.id, doctorId: doctors.id, doctorName: doctors.name,
      patientName: consultationBookings.patientName, patientEmail: consultationBookings.patientEmail,
      patientPhone: consultationBookings.patientPhone, startsAt: consultationBookings.startsAt,
      endsAt: consultationBookings.endsAt, price: consultationBookings.price,
      status: consultationBookings.status, paymentStatus: consultationBookings.paymentStatus,
      patientReason: consultationBookings.patientReason, doctorNotes: consultationBookings.doctorNotes,
      meetingUrl: consultationBookings.meetingUrl,
      paymentId: consultationPayments.id, providerOrderId: consultationPayments.providerOrderId,
      providerPaymentId: consultationPayments.providerPaymentId, paymentAmount: consultationPayments.amount,
      paymentRecordStatus: consultationPayments.status, refundedAmount: consultationPayments.refundedAmount,
    }).from(consultationBookings).innerJoin(doctors, eq(consultationBookings.doctorId, doctors.id))
      .leftJoin(consultationPayments, eq(consultationPayments.bookingId, consultationBookings.id))
      .where(and(...filters)).orderBy(desc(consultationBookings.startsAt))
      .limit(pageSize + 1).offset((page - 1) * pageSize);
    const hasMore = rows.length > pageSize;
    const paymentIds = rows.flatMap((row) => row.paymentId ? [row.paymentId] : []);
    const refundRows = paymentIds.length ? await db.select({
      paymentId: consultationRefunds.paymentId, id: consultationRefunds.id,
      providerRefundId: consultationRefunds.providerRefundId, amount: consultationRefunds.amount,
      status: consultationRefunds.status, reason: consultationRefunds.reason,
    }).from(consultationRefunds).where(inArray(consultationRefunds.paymentId, paymentIds)) : [];
    const refundsByPayment = new Map<string, typeof refundRows>();
    for (const refund of refundRows) {
      const list = refundsByPayment.get(refund.paymentId) || [];
      list.push(refund);
      refundsByPayment.set(refund.paymentId, list);
    }
    return NextResponse.json({ consultations: rows.slice(0, pageSize).map((row) => ({
      ...row, reason: decryptPrivateValue(row.patientReason),
      refunds: refundsByPayment.get(row.paymentId || "") || [],
      notes: decryptPrivateValue(row.doctorNotes), patientReason: undefined, doctorNotes: undefined,
    })), page, pageSize, hasMore });
  } catch (error) {
    return errorResponse(error);
  }
}
