"use client";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import type { AppState, InvoiceRow, Status } from "@/lib/types";
import { useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { rs, shortDay } from "@/lib/format";
import { usePanel } from "@/components/shell";
import { STATUS, StatusChip } from "@/components/status";
import { NowLine, Track, TrackAxis, TrackClock, TrackLegend } from "@/components/track";

const ORDER = Object.keys(STATUS) as Status[];
type Sort = "invoice" | "amount" | "overdue" | "next";

export default function Invoices() {
  const { data, error } = useData<InvoiceRow[]>("invoices");
  const { data: state } = useData<AppState>("state");
  const { openInvoice, go } = usePanel();
  const [q, setQ] = useState(""), [only, setOnly] = useState<Status | null>(null), [sort, setSort] = useState<Sort>("invoice");
  const rows = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = (data ?? []).filter((i) => (!only || i.status === only) && words.every((w) => `${i.invoice_no} ${i.customer} ${i.contact_name}`.toLowerCase().includes(w)));
    const by: Record<Sort, (a: InvoiceRow, b: InvoiceRow) => number> = {
      invoice: (a, b) => a.invoice_no.localeCompare(b.invoice_no), amount: (a, b) => b.balance - a.balance, overdue: (a, b) => b.days_overdue - a.days_overdue,
      next: (a, b) => (a.next.at ?? "9").localeCompare(b.next.at ?? "9"),
    };
    return list.sort(by[sort]);
  }, [data, q, only, sort]);
  if (!data) return <p className="py-10 text-mute">{error?.message ?? "Loading"}</p>;
  const counts = state?.counts;
  const total = Object.values(counts ?? {}).reduce((a, b) => a + b, 0) || 1;
  const cols = "grid grid-cols-[1fr_auto] items-center gap-x-3 px-3.5 lg:grid-cols-[4.4rem_minmax(9rem,13rem)_6.6rem_10.4rem_minmax(18rem,1fr)_10rem]";
  return (
    <div className="pt-5">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="mr-auto"><h1 className="text-xl font-semibold tracking-tight">All invoices</h1><p className="text-mute">{rs(state?.outstanding ?? 0)} still to collect.</p></div>
        <label className="relative"><span className="sr-only">Search invoices</span><Search size={15} className="absolute top-2.5 left-2.5 text-mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Invoice or customer" className="field w-60 pl-8" /></label>
        <label className="flex items-center gap-2"><span className="text-mute">Sort by</span><select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="field"><option value="invoice">Invoice</option><option value="amount">Amount</option><option value="overdue">Days late</option><option value="next">Next action</option></select></label>
        {!!counts?.NOT_STARTED && <button className="btn btn-primary min-h-9" onClick={() => go({ start: "1" })}>Start chasing more</button>}
      </div>

      {counts && (
        <div className="mt-4">
          <div aria-hidden className="flex h-2 gap-[2px] overflow-hidden rounded-full">{ORDER.filter((s) => counts[s]).map((s) => <i key={s} className={cn("transition-[flex-grow] duration-700", STATUS[s].dot, only && only !== s && "opacity-25")} style={{ flexGrow: counts[s] / total }} />)}</div>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Filter by status">
            <button aria-pressed={!only} onClick={() => setOnly(null)} className={cn("rounded-md px-2.5 py-1 font-medium", !only ? "bg-ink text-white" : "text-mute hover:bg-card")}>All {total}</button>
            {ORDER.filter((s) => counts[s]).map((s) => <button key={s} aria-pressed={only === s} onClick={() => setOnly(only === s ? null : s)} className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium", only === s ? "bg-ink text-white" : "text-mute hover:bg-card hover:text-ink")}><i className={cn("size-2 rounded-full", STATUS[s].dot)} />{STATUS[s].label} {counts[s]}</button>)}
          </div>
        </div>
      )}

      <TrackClock className="mt-4 rounded-lg border bg-card">
        <div className={cn(cols, "sticky top-[3.3rem] z-20 rounded-t-lg border-b bg-card text-[13px] text-mute max-lg:hidden")}>
          <span>Invoice</span><span>Customer</span><span className="text-right">Balance</span><span className="pl-2">Status</span><div className="relative"><TrackAxis /></div><span>Next</span>
        </div>
        <ul>
          {rows.map((i) => (
            <li key={i.invoice_no} className="border-b last:border-b-0">
              <button onClick={() => openInvoice(i.invoice_no)} className={cn(cols, "w-full py-1 text-left hover:bg-[#f6fafb] focus-visible:-outline-offset-2 max-lg:py-3")}>
                <span className="font-mono text-[13px] max-lg:order-2 max-lg:text-right">{i.invoice_no}</span>
                <span className="min-w-0 max-lg:order-1"><span className="block truncate font-medium">{i.customer}</span><span className="block truncate text-[13px] text-mute">{i.days_overdue} days late</span></span>
                <span className="text-right font-medium max-lg:order-4">{rs(i.balance)}</span>
                <span className="pl-2 max-lg:order-3 max-lg:pl-0"><StatusChip status={i.status} /></span>
                <span className="block min-w-0 max-lg:order-6 max-lg:col-span-2 max-lg:mt-1.5"><Track invoice={i} /></span>
                <span className="min-w-0 max-lg:order-5 max-lg:col-span-2">{i.case ? <span className="block truncate font-medium text-disputed">{i.case.label}</span> : <span className={cn("block truncate", !i.next.at && "text-mute")}>{i.next.text}</span>}{i.next.at && <span className="block text-[13px] text-mute">{shortDay(i.next.at)}</span>}</span>
              </button>
            </li>
          ))}
          {!rows.length && <li className="px-4 py-10 text-center text-mute">No invoice matches. <button className="link" onClick={() => { setQ(""); setOnly(null); }}>Clear the filters</button></li>}
        </ul>
        <div className={cn(cols, "relative rounded-b-lg border-t py-1 max-lg:hidden")}><span /><span /><span /><span /><div className="lane h-5"><NowLine /><span className="absolute top-0 left-[42%] pl-2 text-[13px] font-medium text-petrol">Now</span></div><span /></div>
      </TrackClock>
      <div className="mt-3"><TrackLegend /></div>
    </div>
  );
}
