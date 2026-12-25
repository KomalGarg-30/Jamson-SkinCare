"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatPrice } from "@/lib/utils";

type CouponKind = "influencer" | "personal";
type CouponType = "percentage" | "fixed";
type Scope = { categoryId: string | null; productId: string | null };
type CouponRow = {
  id: string;
  code: string;
  kind: CouponKind;
  type: CouponType;
  value: number;
  maxDiscount: number | null;
  startsAt: string;
  expiresAt: string;
  minOrder: number;
  maxUses: number | null;
  usedCount: number;
  maxUsesPerCustomer: number | null;
  appliesToAll: boolean;
  isActive: boolean;
  archivedAt: string | null;
  status: string;
  assignment: { email: string; userId: string | null; name: string | null } | null;
  scopes: Scope[];
  stats: { uses: number; reserved: number; uniqueCustomers: number; itemsSold: number; grossSales: number; discountGiven: number; refunds: number; netSales: number };
};
type Option = { id: string; name: string };
type ProductOption = Option & { sku: string; categoryId: string };
type DashboardTotals = { uses: number; grossSales: number; discountGiven: number; refunds: number; netSales: number };
type Draft = {
  id?: string;
  code: string;
  kind: CouponKind;
  type: CouponType;
  value: string;
  maxDiscount: string;
  startsAt: string;
  expiresAt: string;
  minOrder: string;
  maxUses: string;
  maxUsesPerCustomer: string;
  appliesToAll: boolean;
  categoryIds: string[];
  productIds: string[];
  assignmentEmail: string;
  isActive: boolean;
};

const emptyDraft = (): Draft => ({
  code: "", kind: "influencer", type: "percentage", value: "", maxDiscount: "",
  startsAt: toIstInput(new Date()), expiresAt: "", minOrder: "0", maxUses: "",
  maxUsesPerCustomer: "", appliesToAll: true, categoryIds: [], productIds: [],
  assignmentEmail: "", isActive: true,
});

function toIstInput(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

function formatCouponValue(row: CouponRow) {
  return row.type === "percentage" ? `${row.value}% off` : `${formatPrice(row.value)} off`;
}

function numberField(value: string) {
  return value.trim() === "" ? null : Number(value);
}

export function AdminCouponsDashboard() {
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  const [categories, setCategories] = useState<Option[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [totals, setTotals] = useState<DashboardTotals>({ uses: 0, grossSales: 0, discountGiven: 0, refunds: 0, netSales: 0 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [archived, setArchived] = useState("false");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [details, setDetails] = useState<{ id: string; mode: "orders" | "events"; data: unknown[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (query.trim()) params.set("q", query.trim());
    if (status) params.set("status", status);
    if (kind) params.set("kind", kind);
    if (archived) params.set("archived", archived);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const response = await fetch(`/api/admin/coupons?${params}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load coupons.");
    setCoupons(result.coupons ?? []);
    setTotals(result.summary);
  }, [query, status, kind, archived, from, to]);

  useEffect(() => {
    Promise.all([
      fetch("/api/admin/coupons/options").then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not load coupon options.");
        setCategories(result.categories ?? []);
        setProducts(result.products ?? []);
      }),
      load(),
    ]).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load coupons."));
  }, [load]);

  const influencerTotals = useMemo(() => {
    const grouped = new Map<string, DashboardTotals>();
    for (const coupon of coupons) {
      if (coupon.kind !== "influencer" || !coupon.assignment) continue;
      const current = grouped.get(coupon.assignment.email) ?? { uses: 0, grossSales: 0, discountGiven: 0, refunds: 0, netSales: 0 };
      grouped.set(coupon.assignment.email, {
        uses: current.uses + coupon.stats.uses,
        grossSales: current.grossSales + coupon.stats.grossSales,
        discountGiven: current.discountGiven + coupon.stats.discountGiven,
        refunds: current.refunds + coupon.stats.refunds,
        netSales: current.netSales + coupon.stats.netSales,
      });
    }
    return [...grouped.entries()];
  }, [coupons]);

  const csvUrl = useMemo(() => {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    return `/api/admin/coupons/export?${params}`;
  }, [from, to]);

  function editCoupon(coupon: CouponRow) {
    setDraft({
      id: coupon.id,
      code: coupon.code,
      kind: coupon.kind,
      type: coupon.type,
      value: String(coupon.type === "fixed" ? coupon.value / 100 : coupon.value),
      maxDiscount: coupon.maxDiscount === null ? "" : String(coupon.maxDiscount / 100),
      startsAt: toIstInput(new Date(coupon.startsAt)),
      expiresAt: toIstInput(new Date(coupon.expiresAt)),
      minOrder: String(coupon.minOrder / 100),
      maxUses: coupon.maxUses === null ? "" : String(coupon.maxUses),
      maxUsesPerCustomer: coupon.maxUsesPerCustomer === null ? "" : String(coupon.maxUsesPerCustomer),
      appliesToAll: coupon.appliesToAll,
      categoryIds: coupon.scopes.flatMap((scope) => scope.categoryId ? [scope.categoryId] : []),
      productIds: coupon.scopes.flatMap((scope) => scope.productId ? [scope.productId] : []),
      assignmentEmail: coupon.assignment?.email ?? "",
      isActive: coupon.isActive,
    });
    setError("");
    setNotice("");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true); setError(""); setNotice("");
    const scopes = [
      ...draft.categoryIds.map((categoryId) => ({ categoryId, productId: null })),
      ...draft.productIds.map((productId) => ({ categoryId: null, productId })),
    ];
    const payload = {
      ...(draft.id ? { id: draft.id } : {}),
      code: draft.code,
      kind: draft.kind,
      type: draft.type,
      value: Number(draft.value),
      maxDiscount: numberField(draft.maxDiscount),
      startsAt: draft.startsAt,
      expiresAt: draft.expiresAt,
      minOrder: Number(draft.minOrder || 0),
      maxUses: numberField(draft.maxUses),
      maxUsesPerCustomer: numberField(draft.maxUsesPerCustomer),
      appliesToAll: draft.appliesToAll,
      scopes,
      assignmentEmail: draft.assignmentEmail,
      isActive: draft.isActive,
    };
    try {
      const response = await fetch("/api/admin/coupons", {
        method: draft.id ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save this coupon.");
      setDraft(null);
      setNotice(result.emailError || (payload.id ? "Coupon updated." : "Coupon created and assigned."));
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save this coupon.");
    } finally {
      setBusy(false);
    }
  }

  async function updateStatus(coupon: CouponRow, isActive: boolean) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/coupons", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: coupon.id, isActive }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update coupon status.");
      await load();
      setNotice(isActive ? "Coupon activated." : "Coupon paused.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update coupon status.");
    } finally {
      setBusy(false);
    }
  }

  async function archiveCoupon(coupon: CouponRow) {
    if (!window.confirm(`Archive ${coupon.code}? It will no longer be redeemable.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/admin/coupons", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: coupon.id, archive: true }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not archive this coupon.");
      await load();
      setNotice("Coupon archived.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not archive this coupon.");
    } finally {
      setBusy(false);
    }
  }

  async function loadDetails(coupon: CouponRow, mode: "orders" | "events") {
    setDetails(null); setBusy(true); setError("");
    try {
      const response = await fetch(`/api/admin/coupons/${coupon.id}/${mode}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Could not load coupon ${mode}.`);
      setDetails({ id: coupon.id, mode, data: result[mode] ?? [] });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Could not load coupon ${mode}.`);
    } finally {
      setBusy(false);
    }
  }

  return <section className="container-page py-10">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><p className="text-xs font-semibold uppercase tracking-[.2em] text-sage-dark">Admin</p><h1 className="mt-2 font-serif text-4xl">Coupons</h1></div>
      <button className="button-primary" onClick={() => { setDraft(emptyDraft()); setDetails(null); }}>Create coupon</button>
    </div>
    {error && <p role="alert" className="mt-4 rounded-xl bg-rose-50 p-4 text-sm text-rose-800">{error}</p>}
    {notice && <p role="status" className="mt-4 rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">{notice}</p>}

    {draft && <form onSubmit={submit} className="mt-6 grid gap-4 rounded-2xl bg-white p-5 md:grid-cols-2">
      <h2 className="font-serif text-2xl md:col-span-2">{draft.id ? "Edit coupon" : "Create coupon"}</h2>
      <label className="grid gap-1 text-sm">Code (leave blank to generate)<input className="field font-mono uppercase" maxLength={50} value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Coupon type<select className="field" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as CouponKind })}><option value="influencer">Influencer (shareable)</option><option value="personal">Personal (assigned account only)</option></select></label>
      <label className="grid gap-1 text-sm">Discount type<select className="field" value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value as CouponType })}><option value="percentage">Percentage</option><option value="fixed">Flat amount (₹)</option></select></label>
      <label className="grid gap-1 text-sm">{draft.type === "percentage" ? "Discount (%)" : "Discount (₹)"}<input className="field" type="number" min={draft.type === "percentage" ? "1" : "0.01"} max={draft.type === "percentage" ? "100" : undefined} step={draft.type === "percentage" ? "1" : "0.01"} required value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Maximum discount (₹, optional)<input className="field" type="number" min="0.01" step="0.01" value={draft.maxDiscount} onChange={(event) => setDraft({ ...draft, maxDiscount: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Minimum eligible order (₹)<input className="field" type="number" min="0" step="0.01" value={draft.minOrder} onChange={(event) => setDraft({ ...draft, minOrder: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Valid from (IST)<input className="field" type="datetime-local" required value={draft.startsAt} onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Valid until (IST)<input className="field" type="datetime-local" required value={draft.expiresAt} onChange={(event) => setDraft({ ...draft, expiresAt: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Total usage limit (blank = unlimited)<input className="field" type="number" min="1" step="1" value={draft.maxUses} onChange={(event) => setDraft({ ...draft, maxUses: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Per-customer usage limit (blank = unlimited)<input className="field" type="number" min="1" step="1" value={draft.maxUsesPerCustomer} onChange={(event) => setDraft({ ...draft, maxUsesPerCustomer: event.target.value })} /></label>
      <label className="grid gap-1 text-sm">Assign to email<input className="field" type="email" required value={draft.assignmentEmail} onChange={(event) => setDraft({ ...draft, assignmentEmail: event.target.value })} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isActive} onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} /> Active when valid</label>
      <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={draft.appliesToAll} onChange={(event) => setDraft({ ...draft, appliesToAll: event.target.checked })} /> Applies to all products</label>
      {!draft.appliesToAll && <div className="grid gap-3 md:col-span-2 md:grid-cols-2">
        <fieldset className="max-h-48 overflow-auto rounded-xl border border-ink/10 p-3"><legend className="px-1 text-sm font-medium">Categories</legend>{categories.map((category) => <label key={category.id} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={draft.categoryIds.includes(category.id)} onChange={(event) => setDraft({ ...draft, categoryIds: event.target.checked ? [...draft.categoryIds, category.id] : draft.categoryIds.filter((id) => id !== category.id) })} />{category.name}</label>)}</fieldset>
        <fieldset className="max-h-48 overflow-auto rounded-xl border border-ink/10 p-3"><legend className="px-1 text-sm font-medium">Products</legend>{products.map((product) => <label key={product.id} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={draft.productIds.includes(product.id)} onChange={(event) => setDraft({ ...draft, productIds: event.target.checked ? [...draft.productIds, product.id] : draft.productIds.filter((id) => id !== product.id) })} />{product.name} <span className="text-xs text-ink/50">{product.sku}</span></label>)}</fieldset>
      </div>}
      <div className="flex gap-3 md:col-span-2"><button disabled={busy} className="button-primary">{busy ? "Saving…" : draft.id ? "Save changes" : "Create and assign"}</button><button type="button" className="button-secondary" onClick={() => setDraft(null)}>Cancel</button></div>
    </form>}

    <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <Metric label="Redeemed orders" value={String(totals.uses)} />
      <Metric label="Gross sales" value={formatPrice(totals.grossSales)} />
      <Metric label="Discounts" value={formatPrice(totals.discountGiven)} />
      <Metric label="Refunds" value={formatPrice(totals.refunds)} />
      <Metric label="Net sales" value={formatPrice(totals.netSales)} />
    </div>
    <div className="mt-5 grid gap-3 rounded-2xl bg-white p-4 md:grid-cols-6">
      <label className="grid gap-1 text-sm md:col-span-2">Search code<input className="field" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search coupons" /></label>
      <label className="grid gap-1 text-sm">Status<select className="field" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option>{["scheduled", "active", "paused", "expired", "used_up", "archived"].map((item) => <option key={item} value={item}>{item.replace("_", " ")}</option>)}</select></label>
      <label className="grid gap-1 text-sm">Kind<select className="field" value={kind} onChange={(event) => setKind(event.target.value)}><option value="">All kinds</option><option value="influencer">Influencer</option><option value="personal">Personal</option></select></label>
      <label className="grid gap-1 text-sm">From (IST)<input className="field" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">To (IST)<input className="field" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">Archived<select className="field" value={archived} onChange={(event) => setArchived(event.target.value)}><option value="false">Exclude archived</option><option value="true">Archived only</option><option value="all">All</option></select></label>
      <div className="flex items-end gap-2"><button className="button-secondary" onClick={() => void load().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Could not load coupons."))}>Apply filters</button><a className="button-secondary" href={csvUrl}>Export CSV</a></div>
    </div>

    {influencerTotals.length > 0 && <div className="mt-5 rounded-2xl bg-white p-5"><h2 className="font-serif text-2xl">Influencer totals</h2><div className="mt-3 grid gap-3">{influencerTotals.map(([email, total]) => <div key={email} className="grid gap-2 border-b border-ink/10 pb-3 text-sm sm:grid-cols-5"><strong className="sm:col-span-1">{email}</strong><span>{total.uses} uses</span><span>Gross {formatPrice(total.grossSales)}</span><span>Discount {formatPrice(total.discountGiven)}</span><span>Net {formatPrice(total.netSales)}</span></div>)}</div></div>}

    <div className="mt-5 grid gap-4">
      {coupons.map((coupon) => <article key={coupon.id} className="rounded-2xl bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><div className="flex flex-wrap items-center gap-3"><h2 className="font-mono text-xl font-semibold">{coupon.code}</h2><span className="rounded-full bg-sand px-2.5 py-1 text-xs capitalize">{coupon.status.replace("_", " ")}</span></div><p className="mt-1 text-sm capitalize text-ink/60">{coupon.kind} · {formatCouponValue(coupon)} · assigned to {coupon.assignment?.email ?? "unassigned"}{!coupon.assignment?.userId && coupon.assignment ? " (pending verification)" : ""}</p><p className="mt-1 text-xs text-ink/50">Valid {new Date(coupon.startsAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} – {new Date(coupon.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</p></div>
          <div className="flex flex-wrap gap-2"><button className="button-secondary" onClick={() => editCoupon(coupon)} disabled={Boolean(coupon.archivedAt)}>Edit</button>{!coupon.archivedAt && <button className="button-secondary" onClick={() => void updateStatus(coupon, !coupon.isActive)} disabled={busy}>{coupon.isActive ? "Pause" : "Activate"}</button>}{!coupon.archivedAt && <button className="button-secondary text-rose-800" onClick={() => void archiveCoupon(coupon)} disabled={busy}>Archive</button>}<button className="button-secondary" onClick={() => void loadDetails(coupon, "orders")}>Orders</button><button className="button-secondary" onClick={() => void loadDetails(coupon, "events")}>History</button></div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4 lg:grid-cols-8">
          <Metric label="Uses" value={`${coupon.stats.uses}${coupon.stats.reserved ? ` (+${coupon.stats.reserved} reserved)` : ""}`} />
          <Metric label="Unique customers" value={String(coupon.stats.uniqueCustomers)} />
          <Metric label="Items sold" value={String(coupon.stats.itemsSold)} />
          <Metric label="Gross sales" value={formatPrice(coupon.stats.grossSales)} />
          <Metric label="Discount" value={formatPrice(coupon.stats.discountGiven)} />
          <Metric label="Refunds" value={formatPrice(coupon.stats.refunds)} />
          <Metric label="Net sales" value={formatPrice(coupon.stats.netSales)} />
          <Metric label="Usage capacity" value={coupon.maxUses === null ? "Unlimited" : `${coupon.usedCount}/${coupon.maxUses}`} />
        </div>
      </article>)}
      {!coupons.length && <div className="rounded-2xl bg-white p-10 text-center text-sm text-ink/55">No coupons match these filters.</div>}
    </div>

    {details && <div className="fixed inset-0 z-50 overflow-y-auto bg-ink/50 p-4" role="dialog" aria-modal="true">
      <div className="mx-auto my-6 max-w-5xl rounded-2xl bg-cream p-5 sm:p-8">
        <div className="flex items-center justify-between"><h2 className="font-serif text-2xl">{details.mode === "orders" ? "Coupon orders" : "Coupon event history"}</h2><button className="button-secondary" onClick={() => setDetails(null)}>Close</button></div>
        {details.mode === "orders" ? <div className="mt-4 grid gap-3">{(details.data as Array<Record<string, unknown>>).map((order) => {
          const items = order.items as Array<{ productName: string; quantity: number; unitPrice: number; couponDiscount: number }> | undefined;
          const address = order.shippingAddress as Record<string, string> | undefined;
          return <article key={String(order.orderId)} className="rounded-xl bg-white p-4 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><strong>Order #{String(order.orderId).slice(0, 8).toUpperCase()} · {String(order.status)}</strong><span>{formatPrice(Number(order.total))} · {String(order.redemptionStatus)}</span></div>
            <p className="mt-2">{String(order.customerName)} · {String(order.customerEmail)} · {String(order.customerPhone ?? "No phone")}</p>
            <p className="mt-1 text-xs text-ink/55">{address ? `${address.line1 ?? ""}, ${address.city ?? ""}, ${address.state ?? ""} ${address.pincode ?? ""}` : ""} · {new Date(String(order.createdAt)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</p>
            <p className="mt-2 text-xs">Gross {formatPrice(Number(order.subtotal))} · Discount {formatPrice(Number(order.discountAmount))} · Refunded {formatPrice(Number(order.refunded))}</p>
            <ul className="mt-2 grid gap-1 text-xs text-ink/60">{items?.map((item, index) => <li key={`${String(order.orderId)}-${index}`}>{item.productName} × {item.quantity} · {formatPrice(item.unitPrice)} · Coupon share {formatPrice(item.couponDiscount)}</li>)}</ul>
          </article>;
        })}{details.data.length === 0 && <p className="rounded-xl bg-white p-5 text-sm text-ink/55">No orders found.</p>}</div> :
          <div className="mt-4 grid gap-2">{(details.data as Array<Record<string, unknown>>).map((event) => <article key={String(event.id)} className="rounded-xl bg-white p-4 text-sm"><div className="flex flex-wrap justify-between gap-2"><strong className="capitalize">{String(event.eventType).replaceAll("_", " ")}</strong><time className="text-xs text-ink/50">{new Date(String(event.createdAt)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</time></div><p className="mt-1 text-xs text-ink/60">{String(event.actorName ?? event.actorEmail ?? event.actorType)}{typeof event.reason === "string" && event.reason ? ` · ${event.reason}` : ""}</p>{event.oldValue !== null && event.oldValue !== undefined && <details className="mt-2"><summary className="cursor-pointer text-xs underline">Change details</summary><pre className="mt-2 overflow-auto rounded bg-sand p-2 text-xs">{JSON.stringify({ old: event.oldValue, new: event.newValue }, null, 2)}</pre></details>}</article>)}</div>}
      </div>
    </div>}
  </section>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-sand/60 p-3"><p className="text-xs text-ink/55">{label}</p><p className="mt-1 font-medium">{value}</p></div>;
}
