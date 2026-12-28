"use client";
import { useState } from "react";
import { CalendarClock, CalendarPlus, CircleSlash, MessageSquareReply, Send, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { AppState, InvoiceRow, LogEvent } from "@/lib/types";
import { useData, useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, longDay, plural, rs, shortDay } from "@/lib/format";
import { EASE, Reveal, Rolling } from "./motion";
import { showScheduler } from "./scheduler";
import { usePanel } from "./shell";
import { WITH_PERSON } from "./status";

const sum = (list: InvoiceRow[], f: (i: InvoiceRow) => number = (i) => i.balance) => list.reduce((s, i) => s + f(i), 0);
const pct = (v: number, of: number) => (v > 0 && v / of < 0.01 ? "<1" : Math.round((v / of) * 100)) + "%";

/** What is owed and who has the next move. The bar and the figures under it are one chart. */
export function Numbers({ state, invoices }: { state: AppState; invoices: InvoiceRow[] }) {
  const of = (...s: InvoiceRow["status"][]) => invoices.filter((i) => s.includes(i.status));
  const yours = of(...WITH_PERSON), agents = of("CHASING", "PROMISED"), idle = of("NOT_STARTED");
  const collected = sum(invoices, (i) => i.received), paid = invoices.filter((i) => i.received > 0).length;
  const parts = [
    { name: "Needs you", v: sum(yours), note: yours.length ? plural(yours.length, "invoice") : "Nothing waiting", c: "#ffb14a" }, { name: "With the agent", v: sum(agents), note: `${state.counts.CHASING} chasing, ${state.counts.PROMISED} promised`, c: "#7f97ff" },
    { name: "Collected", v: collected, note: paid ? plural(paid, "invoice") : "Nothing confirmed yet", c: "#3fd39a" }, { name: "Not started", v: sum(idle), note: plural(idle.length, "invoice"), c: "#4a5178" },
  ];
  const all = parts.reduce((s, p) => s + p.v, 0) || 1;
  return (
    <Reveal>
      <section aria-label="Outstanding" className="on-dark panel grid gap-x-12 px-5 py-5 sm:px-7 min-[1180px]:grid-cols-[auto_minmax(0,1fr)] min-[1180px]:items-center">
        <div><p className="text-white/70">Outstanding</p>
        <p className="mt-0.5 text-[34px] leading-tight font-semibold tracking-[-.03em] sm:text-[44px]"><Rolling value={state.outstanding} format={rs} /></p></div>
        <div className="mt-4 min-[1180px]:mt-0"><div aria-hidden className="flex h-2.5 gap-[3px]">{parts.filter((p) => p.v > 0).map((p) => <motion.i key={p.name} initial={{ flexGrow: 0 }} animate={{ flexGrow: p.v / all }} transition={{ duration: 0.8, ease: EASE }} className="min-w-1.5 basis-0 rounded-[4px]" style={{ background: p.c }} />)}</div>
        <dl className="mt-3.5 grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-4">{parts.map((p) => (
          <div key={p.name}><dt className="flex items-center gap-2 text-[13px] text-white/70"><i aria-hidden className="size-2 rounded-[3px]" style={{ background: p.c }} />{p.name}<span>{pct(p.v, all)}</span></dt>
            <dd className="mt-0.5 text-[17px] font-semibold tracking-tight sm:text-xl"><Rolling value={p.v} format={rs} /></dd><dd className="text-[13px] text-white/70 max-sm:hidden">{p.note}</dd></div>
        ))}</dl></div>
      </section>
    </Reveal>
  );
}

const DID: Record<string, [typeof Send, string]> = { email_sent: [Send, "text-brand"], reply_received: [MessageSquareReply, "text-awaiting"], reply_acted: [Sparkles, "text-awaiting"], email_skipped: [CircleSlash, "text-mute"], promise_missed: [CalendarClock, "text-hold"], playbook_finished: [CalendarClock, "text-hold"] };

/** The agent at work: the last few things it did, as they happen. */
export function Live({ state }: { state: AppState }) {
  const { data } = useData<LogEvent[]>(`events?type=${Object.keys(DID).join(",")}&limit=3`);
  const { openInvoice } = usePanel();
  const on = state.worker_alive && !state.sending_paused && !state.paused;
  return (
    <section aria-labelledby="live-h" className="card overflow-hidden">
      <h2 id="live-h" className="flex items-center gap-2.5 px-4 pt-3.5 pb-1 font-semibold"><span aria-hidden className="relative grid size-2.5 place-items-center">{on && <i className="absolute size-2.5 animate-ping rounded-full bg-[#12a870]/60 motion-reduce:hidden" />}<i className={cn("size-2 rounded-full", on ? "bg-[#12a870]" : "bg-[#f5820b]")} /></span>{!state.worker_alive ? "Agent isn’t running" : state.sending_paused ? "Sending is paused" : state.paused ? "Agent waiting, clock paused" : "Agent at work"}</h2>
      {!data?.length ? <p className="px-4 pt-1 pb-4 text-mute">{data ? "What the agent does appears here." : "Loading"}</p> : (
        <ul className="pb-1.5"><AnimatePresence initial={false}>{data.map((e) => { const [Icon, tone] = DID[e.type] ?? [Send, "text-mute"]; return (
          <motion.li key={e.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} transition={{ duration: 0.35, ease: EASE }} className="overflow-hidden">
            <button onClick={() => e.invoice_no && openInvoice(e.invoice_no)} className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2.5 px-4 py-2 text-left hover:bg-paper"><Icon size={15} className={cn("translate-y-0.5 self-start", tone)} /><span className="min-w-0"><span className="block truncate font-medium">{e.customer ?? "Inbox"}</span><span className="line-clamp-2 text-[13px] leading-snug text-mute">{e.reason}</span></span><time className="text-[12px] text-mute">{shortDay(e.sim_time)}</time></button>
          </motion.li>); })}</AnimatePresence></ul>
      )}
    </section>
  );
}

export function PageHead({ title, state }: { title: string; state: AppState }) {
  const { go, openReply } = usePanel();
  const now = useSimNow(1000);
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:mb-5">
      <div><p className="min-h-5 text-mute">{now > 0 && longDay(now)}</p><h1 className="text-[22px] leading-tight font-semibold tracking-tight sm:text-[27px]">{title}</h1></div>
      <div className="flex gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
        {state.can_simulate && <button onClick={() => openReply()} className="btn min-h-10"><MessageSquareReply size={16} />Test a reply</button>}
        <button onClick={() => go({ start: "1" })} className="btn min-h-10 xl:hidden"><Send size={16} />Bulk start</button>
        <button onClick={showScheduler} className="btn btn-primary min-h-10 max-lg:hidden"><CalendarPlus size={16} />Schedule</button>
      </div>
    </div>
  );
}

const DAY = 86400_000, SPAN = 14;
const KINDS = [["emails", "Emails to send", "#3a5af0"], ["due", "Payments promised", "#0f9a66"]] as const;

/** What the next two weeks hold: emails the agent will send, and payments customers promised. */
export function Ahead({ invoices }: { invoices: InvoiceRow[] }) {
  const now = useSimNow(1000);
  const [at, setAt] = useState<number | null>(null);
  if (!now) return <div className="card h-56" />;
  const start = isoDay(now);
  const days = Array.from({ length: SPAN }, (_, k) => ({ day: isoDay(Date.parse(start + "T12:00:00+05:30") + k * DAY), emails: 0, due: 0, money: 0 }));
  const put = (iso: string) => days.find((d) => d.day === iso);
  for (const i of invoices) {
    for (const t of i.track) if (t.kind === "planned") { const d = put(isoDay(Date.parse(t.at))); if (d) d.emails++; }
    for (const p of i.promises) if (p.status === "ACTIVE") { const d = put(p.due); if (d) { d.due++; d.money += p.amount ?? 0; } }
  }
  const top = Math.max(3, ...days.map((d) => d.emails + d.due)), seen = at === null ? null : days[at];
  const total = days.reduce((s, d) => ({ emails: s.emails + d.emails, due: s.due + d.due }), { emails: 0, due: 0 });
  const words = (d: { emails: number; due: number }) => [d.emails && plural(d.emails, "email"), d.due && plural(d.due, "promised payment")].filter(Boolean).join(", ") || "Nothing planned";
  return (
    <section aria-labelledby="ahead-h" className="card p-4">
      <h2 id="ahead-h" className="font-semibold">Next two weeks</h2>
      <p aria-live="polite" className="min-h-5 truncate text-[13px] text-mute">{seen ? <><b className="font-semibold text-ink">{shortDay(seen.day)}</b>: {words(seen)}{seen.money > 0 && `, ${rs(seen.money)}`}</> : words(total)}</p>
      <ul className="mt-3 grid h-28 gap-[3px] border-b" style={{ gridTemplateColumns: `repeat(${SPAN}, minmax(0, 1fr))` }} onPointerLeave={() => setAt(null)}>
        {days.map((d, k) => (
          <li key={d.day} className="grid">
            <button type="button" aria-label={`${shortDay(d.day)}: ${words(d)}`} onPointerEnter={() => setAt(k)} onFocus={() => setAt(k)} onBlur={() => setAt(null)} onClick={() => setAt(k)} className={cn("flex h-full flex-col justify-end gap-0.5 rounded-t-md px-[2px] transition-colors", at === k && "bg-paper")}>
              {([["due", d.due], ["emails", d.emails]] as const).map(([kind, n]) => n > 0 && <motion.i key={kind} aria-hidden initial={{ height: 0 }} animate={{ height: `${(n / top) * 92}%` }} transition={{ duration: 0.5, ease: EASE }} className={cn("block w-full", (kind === "due" || !d.due) && "rounded-t-[4px]")} style={{ background: KINDS.find((x) => x[0] === kind)![2] }} />)}
            </button>
          </li>
        ))}
      </ul>
      <div aria-hidden className="mt-1 flex justify-between text-[12px] text-mute"><span>Today</span><span>{shortDay(days[7].day)}</span><span>{shortDay(days[SPAN - 1].day)}</span></div>
      <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-mute">{KINDS.map(([k, n, c]) => <li key={k} className="flex items-center gap-1.5"><i aria-hidden className="size-2.5 rounded-[3px]" style={{ background: c }} />{n}</li>)}</ul>
    </section>
  );
}
