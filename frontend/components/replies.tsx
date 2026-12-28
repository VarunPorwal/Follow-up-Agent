"use client";
import { useState } from "react";
import Link from "next/link";
import { Banknote, CalendarCheck, CircleHelp, Loader2, MailX, MessageCircle, ShieldAlert, TriangleAlert } from "lucide-react";
import { motion } from "motion/react";
import type { InvoiceRow, ReplyRow } from "@/lib/types";
import { prefetch, useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, plural, rs, shortDay } from "@/lib/format";
import { EASE } from "./motion";
import { Avatar } from "./avatar";
import { usePanel } from "./shell";

const LOOK: Record<string, [typeof Banknote, string]> = {
  suspicious: [ShieldAlert, "text-disputed"], PROMISE: [CalendarCheck, "text-promised"], PAID: [Banknote, "text-paid"], DISPUTE: [TriangleAlert, "text-disputed"], UNCLEAR: [CircleHelp, "text-awaiting"], bounce: [MailX, "text-disputed"], unreadable: [CircleHelp, "text-awaiting"],
};
const VIEWS: [string, (r: ReplyRow) => boolean][] = [
  ["All", () => true], ["Promises", (r) => r.kind === "PROMISE"], ["Says paid", (r) => r.kind === "PAID"], ["Disputes", (r) => r.kind === "DISPUTE"], ["Other", (r) => !["PROMISE", "PAID", "DISPUTE", "NEW"].includes(r.kind)],
];
const detail = (r: ReplyRow) => [r.paid_amount && rs(r.paid_amount), ...r.instalments.map((i) => `${i.amount ? rs(i.amount) + " " : ""}by ${shortDay(i.due)}`)].filter(Boolean).join(", ");

/** What customers said, newest first, whether or not it needs a decision. */
export function Replies() {
  const { data, error } = useData<ReplyRow[]>("replies");
  const { openInvoice, go } = usePanel();
  const [view, setView] = useState("All");
  const list = (data ?? []).filter(VIEWS.find(([n]) => n === view)![1]);
  const open = (r: ReplyRow) => (r.invoice_nos[0] ? openInvoice(r.invoice_nos[0]) : go({ case: r.case_id ? String(r.case_id) : null }, true));
  return (
    <section aria-labelledby="replies-h" className="card flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 min-[1400px]:px-5">
        <h2 id="replies-h" className="font-semibold">Latest replies</h2>
        {!!data?.length && <div className="flex gap-0.5 max-sm:w-full max-sm:overflow-x-auto sm:ml-auto">{VIEWS.map(([n, f]) => { const k = data.filter(f).length; return (n === "All" || k > 0) && <button key={n} aria-pressed={view === n} onClick={() => setView(n)} className={cn("min-h-7 shrink-0 rounded-full px-2.5 text-[12px] font-medium transition-colors", view === n ? "bg-solid text-on-solid" : "text-mute hover:bg-paper hover:text-ink")}>{n} {k}</button>; })}</div>}
      </div>
      {!list.length ? <p className="px-4 py-5 text-mute min-[1400px]:px-5">{!data ? error?.message ?? "Loading" : data.length ? "None of these right now." : "Replies appear here as soon as they arrive."}</p> : (
        <ul className="flex-1 divide-y">{list.slice(0, 5).map((r) => { const [Icon, tone] = r.kind === "NEW" ? [Loader2, "text-brand"] as const : LOOK[r.kind] ?? [MessageCircle, "text-mute"]; const more = detail(r); return (
          <motion.li key={r.id} layout="position" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }}>
            <button onPointerEnter={() => r.invoice_nos[0] && prefetch(`invoices/${r.invoice_nos[0]}`)} onClick={() => open(r)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2 text-left transition-colors hover:bg-wash min-[1400px]:px-5">
              <Avatar name={r.customer} />
              <span className="min-w-0">
                <span className="flex items-baseline gap-2"><b className="truncate font-semibold">{r.customer}</b><span className="truncate text-[12px] text-mute max-sm:hidden">{r.invoice_nos.join(", ")}</span></span>
                <span className="block truncate text-[12px]"><span className={cn("inline-flex items-center gap-1 align-[-2px] font-medium", tone)}><Icon size={13} className={cn(r.kind === "NEW" && "animate-spin")} />{r.label}{more && ` ${more}`}</span><span className="ml-2 text-mute">“{r.text}”</span></span>
              </span>
              <span className="text-right text-[12px]"><time className="block text-mute">{shortDay(r.at)}</time>{r.case_id && <span className="font-medium text-hold">Needs you</span>}</span>
            </button>
          </motion.li>); })}</ul>
      )}
      {!!data?.length && <Link href="/conversations" className="flex min-h-10 items-center border-t px-4 font-medium text-brand hover:underline min-[1400px]:px-5">See all conversations</Link>}
    </section>
  );
}

/** Who has promised to pay, how much and by when. */
export function Promised({ invoices }: { invoices: InvoiceRow[] }) {
  const { openInvoice } = usePanel();
  const [all, setAll] = useState(false);
  const now = useSimNow(1000), today = now ? isoDay(now) : "";
  // One lump sum across several invoices is one promise, shown once.
  const seen = new Set<string>();
  const list = invoices.flatMap((i) => (i.status === "PAID" || i.status === "CLOSED" ? [] : i.promises.filter((p) => p.status === "ACTIVE" || (p.status === "MISSED" && i.case)).map((p) => ({ i, p })))).filter(({ i, p }) => {
    if (!p.group_invoices.length) return true;
    const key = [i.customer, p.due, ...p.group_invoices].join();
    return !seen.has(key) && !!seen.add(key);
  }).sort((a, b) => a.p.due.localeCompare(b.p.due));
  const missed = list.filter(({ p }) => p.status === "MISSED" || (today && p.due < today)), ahead = list.filter((x) => !missed.includes(x));
  const total = ahead.reduce((s, { p }) => s + (p.amount ?? p.group_amount ?? 0), 0);
  const when = (due: string) => { const n = Math.round((Date.parse(due) - Date.parse(today)) / 86400_000); return n === 0 ? "Due today" : n === 1 ? "Tomorrow" : `In ${plural(n, "day")}`; };
  return (
    <section aria-labelledby="promised-h" className="card flex h-full flex-col">
      <div className="flex min-h-12 items-center justify-between gap-3 border-b px-4 py-2.5"><h2 id="promised-h" className="font-semibold">Promised payments</h2>{total > 0 && <span className="font-medium">{rs(total)}</span>}</div>
      {!list.length ? <p className="px-4 py-5 text-mute">No payment is promised right now.</p> : (
        <ul className="flex-1 divide-y">{[...ahead, ...missed].slice(0, all ? undefined : 5).map(({ i, p }, k, shown) => { const late = missed.some((m) => m.p === p); return (
          <li key={i.invoice_no + p.due + p.status}>{late && !missed.some((m) => m.p === shown[k - 1]?.p) && <h3 className="flex justify-between border-b bg-wash px-4 py-1.5 text-[12px] font-medium text-disputed"><span>Date passed, not confirmed</span><span>{rs(missed.reduce((s, m) => s + (m.p.amount ?? m.p.group_amount ?? 0), 0))}</span></h3>}<button onPointerEnter={() => prefetch(`invoices/${i.invoice_no}`)} onClick={() => openInvoice(i.invoice_no)} className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 px-4 py-2 text-left transition-colors hover:bg-wash">
            <span className="truncate font-medium">{i.customer}</span><span className="text-right font-medium">{rs(p.amount ?? p.group_amount ?? i.balance)}</span>
            <span className="truncate text-[12px] text-mute">{p.group_invoices.length ? p.group_invoices.join(", ") : i.invoice_no}</span><span className="text-right text-[12px] text-mute">{shortDay(p.due)}<span className={cn("ml-1.5 font-medium", i.case ? "text-hold" : "text-promised")}>{late || i.case ? "Needs you" : today && when(p.due)}</span></span>
          </button></li>); })}</ul>
      )}
      {list.length > 5 && <button onClick={() => setAll(!all)} aria-expanded={all} className="min-h-10 border-t px-4 text-left font-medium text-brand hover:underline">{all ? "Show fewer" : `Show all ${list.length}`}</button>}
    </section>
  );
}
