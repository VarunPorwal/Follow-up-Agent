"use client";
import { useMemo, useState } from "react";
import { ListFilter } from "lucide-react";
import type { InvoiceRow, LogEvent } from "@/lib/types";
import { api, useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { EventList } from "@/components/events";
import { usePanel } from "@/components/shell";

const TYPES: [string, string][] = [["", "Everything"], ["email_sent", "Emails sent"], ["email_skipped", "Emails not sent, and why"], ["reply_received,reply_acted", "Replies"], ["promise_missed,playbook_finished", "Handed to a person by time"],
  ["person_action,email_edited,reading_corrected,contact_changed,undone,call_logged,lesson_saved,lesson_changed", "What people did"], ["email_failed,email_unknown,email_refused", "Delivery problems"], ["clock_changed,sending_paused,sending_resumed", "Clock and sending"]];

export default function Activity() {
  const [type, setType] = useState(""), [actor, setActor] = useState(""), [customer, setCustomer] = useState(""), [no, setNo] = useState(""), [filters, setFilters] = useState(false);
  const query = new URLSearchParams(Object.entries({ type, actor, customer, invoice_no: no, limit: "100" }).filter(([, v]) => v)).toString();
  const { data, error } = useData<LogEvent[]>(`events?${query}`);
  const { data: invoices } = useData<InvoiceRow[]>("invoices");
  const { openInvoice } = usePanel();
  const [more, setMore] = useState<{ key: string; list: LogEvent[]; end: boolean }>({ key: "", list: [], end: false });
  const customers = useMemo(() => [...new Set(invoices?.map((i) => i.customer))].sort(), [invoices]);
  const older = more.key === query ? more.list : [];
  const first = data?.at(-1)?.id ?? 0;
  const all = [...(data ?? []), ...older.filter((e) => e.id < first)];
  const filtered = type || actor || customer || no;
  const select = (label: string, value: string, set: (v: string) => void, options: [string, string][]) => <label><span className="mb-1 block text-[12px] text-mute">{label}</span><select value={value} onChange={(e) => set(e.target.value)} className="field max-w-60">{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
  return (
    <div className="max-w-[860px] pt-8">
      <div className="flex items-end justify-between gap-4"><h1 className="text-[20px] sm:text-[21px] font-semibold tracking-tight">Activity</h1>
        <button className="btn min-h-10" aria-expanded={filters} onClick={() => setFilters(!filters)}><ListFilter size={16} />Filter</button></div>
      <div className={cn("rise mt-5 flex-wrap items-end gap-3", filters ? "flex" : "hidden")}>
        {select("Show", type, setType, TYPES)}
        {select("Who acted", actor, setActor, [["", "Anyone"], ["agent", "Agent"], ["person", "Person"], ["system", "System"]])}
        {select("Customer", customer, (v) => { setCustomer(v); setNo(""); }, [["", "Every customer"], ...customers.map((c) => [c, c] as [string, string])])}
        {select("Invoice", no, setNo, [["", "Every invoice"], ...(invoices ?? []).filter((i) => !customer || i.customer === customer).map((i) => [i.invoice_no, i.invoice_no] as [string, string])])}
        {filtered && <button className="link pb-2" onClick={() => { setType(""); setActor(""); setCustomer(""); setNo(""); }}>Clear</button>}
      </div>
      <div className="mt-8" />
      {!data ? <p className="text-mute">{error?.message ?? "Loading"}</p> : !all.length ? <p className="py-8 text-mute">{filtered ? "Nothing matches these filters." : "Nothing has happened yet. Start chasing an invoice and its story appears here."}</p> : (
        <><EventList events={all} onInvoice={openInvoice} />
          {all.length >= 100 && !(more.key === query && more.end) && <button className="btn mt-5" onClick={async () => { const next = await api<LogEvent[]>(`events?${query}&before_id=${all.at(-1)!.id}`); setMore({ key: query, list: [...older, ...next], end: next.length < 100 }); }}>Show older entries</button>}</>
      )}
    </div>
  );
}
