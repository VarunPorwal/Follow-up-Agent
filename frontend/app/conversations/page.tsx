"use client";
import { useState } from "react";
import { ArrowLeft, MessageSquareReply, Search, Send } from "lucide-react";
import { motion } from "motion/react";
import type { InvoiceDetail, InvoiceRow } from "@/lib/types";
import { useData } from "@/lib/data";
import { cn } from "@/lib/cn";
import { rs, shortDay } from "@/lib/format";
import { Avatar } from "@/components/avatar";
import { Story } from "@/components/invoice-sheet";
import { EASE } from "@/components/motion";
import { usePanel } from "@/components/shell";
import { StatusChip, WITH_PERSON } from "@/components/status";

const VIEWS: [string, (i: InvoiceRow) => boolean][] = [
  ["All", () => true], ["Needs you", (i) => WITH_PERSON.includes(i.status)], ["Replied", (i) => i.replied], ["No reply", (i) => !i.replied], ["Finished", (i) => i.status === "PAID" || i.status === "CLOSED"],
];
const past = (i: InvoiceRow) => i.track.filter((t) => t.kind !== "planned" && t.kind !== "end" && t.kind !== "promise");
const latest = (i: InvoiceRow) => past(i).reduce((a, t) => (t.at > a ? t.at : a), "");

/** Everyone the agent has emailed: pick one on the left, read and answer on the right. */
export default function Conversations() {
  const { data, error } = useData<InvoiceRow[]>("invoices");
  const { params, go } = usePanel();
  const [q, setQ] = useState(""), [view, setView] = useState("All");
  const chosen = params.get("with");
  const all = (data ?? []).filter((i) => i.status !== "NOT_STARTED" || i.track.length > 0).sort((a, b) => latest(b).localeCompare(latest(a)));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), keep = VIEWS.find(([n]) => n === view)![1];
  const list = all.filter((i) => keep(i) && words.every((w) => `${i.invoice_no} ${i.customer} ${i.contact_name}`.toLowerCase().includes(w)));
  const no = chosen ?? list[0]?.invoice_no ?? null;
  const { data: d } = useData<InvoiceDetail>(no ? `invoices/${encodeURIComponent(no)}` : null);
  const pick = (x: string | null) => go({ with: x }, !!chosen && !!x);
  if (!data) return <p className="py-10 text-mute">{error?.message ?? "Loading"}</p>;
  if (!all.length) return <div className="py-20 text-center"><h1 className="text-[20px] font-semibold tracking-tight">No conversations yet</h1><p className="mt-1 text-mute">Everyone the agent emails appears here, with their replies.</p><button className="btn btn-primary mt-5" onClick={() => go({ start: "1" })}>Start chasing</button></div>;
  return (
    <div className="pt-6 lg:pt-8">
      <h1 className={cn("text-[20px] font-semibold tracking-tight", chosen && "max-lg:hidden")}>Conversations</h1>
      <div className="mt-4 grid items-start gap-4 lg:h-[calc(100dvh-7.5rem)] lg:grid-cols-[20rem_minmax(0,1fr)]">
        <section aria-label="People" className={cn("card flex min-h-0 flex-col overflow-hidden lg:h-full", chosen && "max-lg:hidden")}>
          <div className="border-b p-2.5">
            <label className="relative block"><span className="sr-only">Search conversations</span><Search size={15} className="absolute top-2.5 left-3 text-mute" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a customer or invoice" className="field min-h-9 w-full pl-9" /></label>
            <div className="mt-2 flex flex-wrap gap-0.5">{VIEWS.map(([n, f]) => <button key={n} aria-pressed={view === n} onClick={() => { setView(n); if (chosen) pick(null); }} className={cn("min-h-7 rounded-full px-2.5 text-[12px] font-medium transition-colors", view === n ? "bg-solid text-on-solid" : "text-mute hover:bg-paper hover:text-ink")}>{n} {all.filter(f).length}</button>)}</div>
          </div>
          <ul className="min-h-0 flex-1 divide-y overflow-y-auto">{list.map((i) => { const sent = i.track.filter((t) => t.kind === "sent").length, replies = i.track.filter((t) => t.kind === "reply").length, last = past(i).at(-1), on = i.invoice_no === no; return (
            <motion.li key={i.invoice_no} layout="position" transition={{ duration: 0.3, ease: EASE }}>
              <button onClick={() => pick(i.invoice_no)} aria-current={on || undefined} className={cn("relative grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 px-3.5 py-3 text-left transition-colors", on ? "lg:bg-chasing-soft" : "hover:bg-paper")}>
                {on && <motion.i aria-hidden layoutId="talk" className="absolute inset-y-0 left-0 w-[3px] bg-solid max-lg:hidden" />}
                <Avatar name={i.customer} />
                <span className="min-w-0">
                  <span className="flex items-baseline gap-2"><b className="truncate font-semibold">{i.customer}</b><time className="ml-auto shrink-0 text-[12px] text-mute">{latest(i) && shortDay(latest(i))}</time></span>
                  <span className="block truncate text-[12px] text-mute"><span className="text-ink">{i.invoice_no}</span>&ensp;{last?.label ?? "No emails yet"}</span>
                  <span className="mt-1.5 flex items-center gap-2.5 text-[12px] text-mute"><StatusChip status={i.status} className="px-2" /><span className="ml-auto flex items-center gap-1" title="Emails sent"><Send size={12} />{sent}<span className="sr-only"> sent</span></span><span className="flex items-center gap-1" title="Replies"><MessageSquareReply size={12} />{replies}<span className="sr-only"> replies</span></span></span>
                </span>
              </button>
            </motion.li>); })}
            {!list.length && <li className="px-4 py-10 text-center text-mute">Nobody matches.</li>}
          </ul>
        </section>
        <section aria-label="Conversation" className={cn("card min-h-0 min-w-0 overflow-y-auto lg:h-full", !chosen && "max-lg:hidden")}>
          <button onClick={() => pick(null)} className="flex min-h-11 items-center gap-2 px-4 font-medium text-mute lg:hidden"><ArrowLeft size={16} />All conversations</button>
          {d && d.invoice.invoice_no === no ? (
            <motion.div key={no} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE }}>
              <header className="flex items-center gap-3 border-b px-5 py-3.5 max-lg:pt-1"><Avatar name={d.invoice.customer} /><div className="min-w-0"><h2 className="truncate text-[15px] font-semibold">{d.invoice.customer}</h2><p className="truncate text-[12px] text-mute">{d.invoice.contact_name}, {d.invoice.invoice_no}, {rs(d.invoice.amount)}</p></div></header>
              <Story d={d} pick={pick} />
            </motion.div>
          ) : <p className="p-6 text-mute">{no ? "Loading" : "Pick someone to see their messages."}</p>}
        </section>
      </div>
    </div>
  );
}
