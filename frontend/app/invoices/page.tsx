"use client";
import { useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import type { AppState, InvoiceRow, Status } from "@/lib/types";
import { useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { rs, shortDay } from "@/lib/format";
import { usePanel } from "@/components/shell";
import { caseTone } from "@/components/worklist";
import { Avatar } from "@/components/avatar";
import { StatusChip, WITH_PERSON } from "@/components/status";

/** Four piles. The two that matter now are open, the others say how much is in them. */
const PILES: { name: string; has: Status[]; bar: string; open?: boolean }[] = [
  { name: "Needs a decision", has: WITH_PERSON, bar: "bg-[#f5820b]", open: true }, { name: "In progress", has: ["CHASING", "PROMISED"], bar: "bg-brand", open: true },
  { name: "Not started", has: ["NOT_STARTED"], bar: "bg-[#cdd1de]" }, { name: "Finished", has: ["PAID", "CLOSED"], bar: "bg-[#12a870]" },
];

export default function Invoices() {
  const { data, error } = useData<InvoiceRow[]>("invoices");
  const { data: state } = useData<AppState>("state");
  const { go } = usePanel();
  const [q, setQ] = useState(""), [open, setOpen] = useState<Record<string, boolean>>({});
  if (!data) return <p className="py-10 text-mute">{error?.message ?? "Loading"}</p>;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = data.filter((i) => words.every((w) => `${i.invoice_no} ${i.customer} ${i.contact_name} ${i.status_label}`.toLowerCase().includes(w)));
  const piles = PILES.map((p) => { const list = rows.filter((i) => p.has.includes(i.status)); return { ...p, list, sum: list.reduce((s, i) => s + i.balance, 0) }; }).filter((p) => p.list.length);
  const quiet = !data.some((i) => i.status !== "NOT_STARTED");
  return (
    <div className="pt-8">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <h1 className="text-[20px] sm:text-[21px] font-semibold tracking-tight">{rs(state?.outstanding ?? 0)} <span className="font-normal text-mute">outstanding</span></h1>
        <label className="relative max-sm:w-full"><span className="sr-only">Search invoices</span><Search size={16} className="absolute top-3 left-3 text-mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find an invoice or customer" className="field min-h-10 w-full pl-9 sm:w-72" /></label>
      </div>
      <div aria-hidden className="mt-6 flex h-2.5 gap-1">{piles.map((p) => <i key={p.name} className={cn("rounded-full transition-[flex-grow] duration-700", p.bar)} style={{ flexGrow: Math.max(p.list.length, 0.6) }} />)}</div>
      <div className="mt-4">
        {piles.map((p) => {
          const shown = !!words.length || (open[p.name] ?? (p.open || quiet));
          return (
            <section key={p.name} className="card mt-3 overflow-hidden">
              <button onClick={() => setOpen({ ...open, [p.name]: !shown })} aria-expanded={shown} className="flex min-h-13 w-full items-center px-5 gap-2.5 text-left">
                <i aria-hidden className={cn("size-2.5 rounded-full", p.bar)} /><h2 className="text-[14px] font-semibold">{p.name}</h2><span className="text-mute">{p.list.length}</span>
                <span className="ml-auto text-mute">{p.name !== "Finished" && rs(p.sum)}</span><ChevronDown size={18} className={cn("text-mute transition-transform", shown && "rotate-180")} />
              </button>
              {shown && <div className="rise border-t">
                <ul className="divide-y">{p.list.map((i) => <Row key={i.invoice_no} i={i} />)}</ul>
                {p.name === "Not started" && <button className="btn btn-primary m-4" onClick={() => go({ start: "1" })}>Start chasing</button>}
              </div>}
            </section>
          );
        })}
      </div>
      {!rows.length && <p className="py-12 text-center text-mute">No invoice matches. <button className="link" onClick={() => setQ("")}>Clear the search</button></p>}
    </div>
  );
}

function Row({ i }: { i: InvoiceRow }) {
  const { openInvoice } = usePanel();
  return (
    <li className="">
      <button onClick={() => openInvoice(i.invoice_no)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 px-5 py-2.5 text-left hover:bg-paper sm:grid-cols-[minmax(0,1fr)_14rem_8rem]">
        <span className="flex min-w-0 items-center gap-3"><Avatar name={i.customer} className="max-sm:hidden" /><span className="min-w-0"><span className="block truncate font-medium">{i.customer}</span><span className="block text-[12px] text-mute">{i.invoice_no}</span></span></span>
        <span className="truncate max-sm:order-3 max-sm:col-span-2">{i.case ? <span className={cn("rounded-full px-2.5 py-0.5 text-[12px] font-medium", caseTone(i.case.code))}>{i.case.label}</span> : i.status === "NOT_STARTED" ? null : i.next.at ? <span className="text-mute">{i.status === "PROMISED" ? "Payment promised" : i.next.text}, {shortDay(i.next.at)}</span> : <StatusChip status={i.status} />}</span>
        <span className="text-right font-medium">{rs(i.balance)}</span>
      </button>
    </li>
  );
}
