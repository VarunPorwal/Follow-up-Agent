"use client";
import { useMemo, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import type { InvoiceRow } from "@/lib/types";
import { prefetch, useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, plural, rs, shortDay } from "@/lib/format";
import { Avatar } from "./avatar";
import { PlanForm } from "./plan-form";
import { usePanel } from "./shell";
import { Sheet } from "./ui/sheet";

const DAY = 86400_000;
const DAYS: [string, number][] = [["Now", 0], ["Tomorrow", 1], ["In 3 days", 3], ["Next week", 7]];
export const canSchedule = (i: InvoiceRow) => i.status === "NOT_STARTED" || i.status === "CHASING";

/** "Now", a quick day or any date in the next 60 days. An empty value means now. */
export function DayPicker({ now, value, onChange }: { now: number; value: string; onChange: (day: string) => void }) {
  const quick = DAYS.map(([label, n]) => [label, n ? isoDay(now + n * DAY) : ""] as const);
  const other = !quick.some(([, d]) => d === value);
  return (
    <div role="group" aria-label="When" className="grid grid-cols-2 gap-1.5">
      {quick.map(([label, d]) => (
        <button key={label} type="button" aria-pressed={d === value} onClick={() => onChange(d)} className={cn("chip", d === value && "chip-on")}>{label}{d && <span className="font-normal opacity-75">{shortDay(d)}</span>}</button>
      ))}
      <label className={cn("chip col-span-2", other && "chip-on")}>Another day<input type="date" aria-label="Another day" value={other ? value : ""} min={isoDay(now)} max={isoDay(now + 60 * DAY)} onChange={(e) => e.target.value && onChange(e.target.value)} className="min-w-0 bg-transparent font-normal outline-none" /></label>
    </div>
  );
}

/** Opens over any page with ?plan=1, or with an invoice already chosen. */
export function SchedulerSheet() {
  const { params, go } = usePanel();
  const open = !!params.get("plan");
  const { data } = useData<InvoiceRow[]>(open ? "invoices" : null);
  return <Sheet wide open={open} onClose={() => go({ plan: null })} title="Schedule follow-ups" description="Set the day and the message of each email, then save them together.">{data ? <Scheduler invoices={data} /> : <p className="p-5 text-mute">Loading</p>}</Sheet>;
}

function Scheduler({ invoices }: { invoices: InvoiceRow[] }) {
  const { params, go } = usePanel();
  const [q, setQ] = useState("");
  const picked = invoices.find((i) => i.invoice_no === params.get("plan") && canSchedule(i));
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return invoices.filter((i) => canSchedule(i) && words.every((w) => `${i.invoice_no} ${i.customer} ${i.contact_name}`.toLowerCase().includes(w))).sort((a, b) => b.days_overdue - a.days_overdue);
  }, [invoices, q]);
  const pick = (no: string | null) => { setQ(""); go({ plan: no ?? "1" }, true); };
  return (
    <div>
      <div className="space-y-4 p-5">
        {picked ? (
          <div className="flex items-start gap-2 rounded-md bg-paper py-2 pr-1.5 pl-3">
            <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{picked.customer}</b><span className="text-[12px] text-mute">{picked.invoice_no}, {rs(picked.balance)}{picked.next.at && `. Now set for ${shortDay(picked.next.at)}`}</span></span>
            <button aria-label="Choose another invoice" onClick={() => pick(null)} className="grid size-8 shrink-0 place-items-center rounded-md text-mute hover:bg-card"><X size={16} /></button>
          </div>
        ) : (
          <div>
            <label className="relative block"><span className="sr-only">Customer or invoice</span><Search size={16} className="absolute top-3 left-3 text-mute" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && found[0]) { e.preventDefault(); pick(found[0].invoice_no); } }} placeholder="Customer or invoice" className="field min-h-10 w-full pl-9" /></label>
            <ul className="mt-3 divide-y overflow-hidden rounded-lg border">
              {found.map((i) => <li key={i.invoice_no}><button type="button" onPointerEnter={() => prefetch(`invoices/${i.invoice_no}`)} onClick={() => pick(i.invoice_no)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-2 text-left transition-colors hover:bg-wash"><Avatar name={i.customer} /><span className="min-w-0"><span className="block truncate font-medium">{i.customer}</span><span className="block text-[12px] text-mute">{i.invoice_no}</span></span><span className="text-right"><span className="block">{rs(i.balance)}</span><span className="block text-[12px] text-mute">{i.next.at ? `Next ${shortDay(i.next.at)}` : `${plural(i.days_overdue, "day")} late`}</span></span></button></li>)}
              {!found.length && <li className="px-3 py-4 text-mute">No invoice to schedule matches that.</li>}
            </ul>
          </div>
        )}
        {picked && <PlanForm key={picked.invoice_no} no={picked.invoice_no} onDone={() => go({ plan: null })} />}
        {!picked && <button onClick={() => go({ plan: null, start: "1" })} className="link">Schedule several at once</button>}
      </div>
    </div>
  );
}

/** What the agent will do next, with a way to change each one. */
export function Upcoming({ invoices }: { invoices: InvoiceRow[] }) {
  const { go, openInvoice } = usePanel();
  const [all, setAll] = useState(false);
  const list = invoices.filter((i) => i.next.at).sort((a, b) => a.next.at!.localeCompare(b.next.at!));
  const change = (no: string) => go({ plan: no });
  return (
    <section aria-labelledby="next-h" className="card">
      <h2 id="next-h" className="border-b px-4 py-3 font-semibold">Coming up {list.length > 0 && <span className="font-normal text-mute">{list.length}</span>}</h2>
      {!list.length ? <p className="px-4 py-3 text-mute">Nothing is scheduled yet.</p> : (
        <ul className="divide-y">
          {(all ? list : list.slice(0, 4)).map((i) => (
            <li key={i.invoice_no} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 py-2.5 pr-2 pl-4 transition-colors last:rounded-b-[18px] hover:bg-wash">
              <Avatar name={i.customer} />
              <button onPointerEnter={() => prefetch(`invoices/${i.invoice_no}`)} onClick={() => openInvoice(i.invoice_no)} className="min-w-0 text-left"><span className="block truncate font-medium">{i.customer}</span><span className="block truncate text-[12px] text-mute">{shortDay(i.next.at!)}, {i.status === "PROMISED" ? "promised to pay" : i.next.text === "Hand to a person" ? "comes to you if unanswered" : i.next.text.toLowerCase()}</span></button>
              {canSchedule(i) && <button onClick={() => change(i.invoice_no)} aria-label={`Change the day for ${i.customer}, ${i.invoice_no}`} className="min-h-9 rounded-md px-2.5 text-[12px] font-medium text-brand hover:bg-paper">Change</button>}
            </li>
          ))}
        </ul>
      )}
      {list.length > 4 && <button onClick={() => setAll(!all)} aria-expanded={all} className="flex min-h-11 w-full items-center gap-1.5 border-t px-4 font-medium text-brand hover:underline">{all ? "Show fewer" : `Show all ${list.length}`}<ChevronDown size={15} className={cn(all && "rotate-180")} /></button>}
    </section>
  );
}
