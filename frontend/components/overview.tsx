"use client";
import Link from "next/link";
import { useState } from "react";
import { Banknote, CalendarPlus, CircleHelp, Mails, MessageSquareReply, Send } from "lucide-react";
import { motion } from "motion/react";
import type { AppState, InvoiceRow } from "@/lib/types";
import { useSimNow } from "@/lib/data";
import { cn } from "@/lib/cn";
import { isoDay, longDay, plural, rs, shortDay } from "@/lib/format";
import { EASE, Reveal, Rolling } from "./motion";
import { showScheduler } from "./scheduler";
import { usePanel } from "./shell";
import { WITH_PERSON } from "./status";

const sum = (list: InvoiceRow[], f: (i: InvoiceRow) => number = (i) => i.balance) => list.reduce((s, i) => s + f(i), 0);
const pct = (v: number, of: number) => (v > 0 && v / of < 0.01 ? "<1" : Math.round((v / of) * 100)) + "%";

/** What is owed, and who has the next move. */
export function Numbers({ state, invoices }: { state: AppState; invoices: InvoiceRow[] }) {
  const yours = invoices.filter((i) => WITH_PERSON.includes(i.status)), agents = invoices.filter((i) => i.status === "CHASING" || i.status === "PROMISED"), idle = invoices.filter((i) => i.status === "NOT_STARTED");
  const collected = sum(invoices, (i) => i.received), billed = sum(invoices, (i) => i.amount) || 1, paid = invoices.filter((i) => i.received > 0).length;
  const parts = [["Needs you", sum(yours), "#ffb35c"], ["With the agent", sum(agents), "#8fa8ff"], ["Not started", sum(idle), "rgb(255 255 255 / .26)"]] as const, open = parts.reduce((s, p) => s + p[1], 0) || 1;
  const cards = [
    { name: "Needs you", value: sum(yours), note: yours.length ? plural(yours.length, "invoice") : "Nothing waiting", Icon: CircleHelp, tone: "bg-[#ffeedd] text-[#c4560a]", href: "#queue" },
    { name: "With the agent", value: sum(agents), note: `${state.counts.CHASING} chasing, ${state.counts.PROMISED} promised`, Icon: Mails, tone: "bg-chasing-soft text-brand", href: "/invoices" },
    { name: "Collected", value: collected, note: paid ? `${pct(collected, billed)} of all billed` : "Nothing confirmed yet", Icon: Banknote, tone: "bg-[#def5ea] text-[#0a7d56]", href: "/invoices" },
  ];
  return (
    <div className="grid gap-3 sm:gap-4 min-[1180px]:grid-cols-[1.35fr_2fr]">
      <Reveal className="grid">
        <section aria-label="Outstanding" className="on-dark balance flex flex-col rounded-[22px] px-5 py-4.5 text-white sm:px-6">
          <p className="font-medium text-white/80">Outstanding</p>
          <p className="text-[30px] leading-tight font-semibold tracking-tight sm:text-[34px]"><Rolling value={state.outstanding} format={rs} /></p>
          <div className="mt-auto pt-4">
            <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">{parts.filter((p) => p[1] > 0).map(([n, v, c]) => <motion.i key={n} initial={{ flexGrow: 0 }} animate={{ flexGrow: v / open }} transition={{ duration: 0.8, ease: EASE }} className="min-w-1 basis-0" style={{ background: c }} />)}</div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-[13px] text-white/85">{parts.map(([n, v, c]) => <li key={n} className="flex items-center gap-1.5"><i aria-hidden className="size-2 rounded-full" style={{ background: c }} />{n} <b className="font-semibold text-white">{pct(v, open)}</b></li>)}</ul>
          </div>
        </section>
      </Reveal>
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        {cards.map(({ name, value, note, Icon, tone, href }, k) => (
          <Reveal key={name} i={k + 1} className="grid">
            <Link href={href} className="group/kpi card flex min-w-0 flex-col items-start px-2.5 py-3 transition-transform hover:-translate-y-0.5 sm:p-4.5">
              <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl max-sm:hidden transition-transform group-hover/kpi:scale-105", tone)}><Icon size={18} strokeWidth={2.2} /></span>
              <span className="font-medium text-mute max-sm:text-[11px] whitespace-nowrap sm:mt-3">{name}</span>
              <span className="text-[13px] font-semibold tracking-tight whitespace-nowrap sm:text-xl min-[1400px]:text-2xl"><Rolling value={value} format={rs} /></span>
              <span className="mt-auto pt-1 text-[13px] text-mute max-sm:hidden">{note}</span>
            </Link>
          </Reveal>
        ))}
      </div>
    </div>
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
const KINDS = [["emails", "Emails to send", "#2f4dbd"], ["due", "Payments promised", "#0f9a66"]] as const;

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
